// Compose agy's copy feedback inside its synchronized screen updates.
// The virtual screen always receives the original stream. Only the visible
// terminal receives the decoration, so repainting can restore covered text.
#include <vterm.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/event.h>
#include <sys/wait.h>
#include <util.h>
#include <signal.h>
#include <fcntl.h>
#include <spawn.h>
#include <cstdlib>
#include <fstream>
#include <ctime>
#include <vector>
extern char **environ;
#include <unistd.h>
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <regex>
#include <string>

namespace {
constexpr char beginFrame[] = "\033[?2026h";
constexpr char endFrame[] = "\033[?2026l";
constexpr size_t markerSize = sizeof(beginFrame) - 1;
constexpr uintptr_t RENEW_TIMER_ID = 1;
constexpr uintptr_t LOCAL_DEBOUNCE_TIMER_ID = 2;
constexpr int LOCAL_DEBOUNCE_MS = 300;

void output(const std::string& s) { std::fwrite(s.data(), 1, s.size(), stdout); }
void moveTo(int row, int col) { std::printf("\033[%d;%dH", row + 1, col + 1); }

void color(const VTermColor& c, int code) {
    if (VTERM_COLOR_IS_DEFAULT_FG(&c) || VTERM_COLOR_IS_DEFAULT_BG(&c)) return;
    if (VTERM_COLOR_IS_INDEXED(&c)) std::printf(";%d;5;%u", code, unsigned(c.indexed.idx));
    else std::printf(";%d;2;%u;%u;%u", code, unsigned(c.rgb.red), unsigned(c.rgb.green), unsigned(c.rgb.blue));
}

void style(const VTermScreenCell& cell) {
    const auto& a = cell.attrs;
    std::fputs("\033[0", stdout);
    if (a.bold) std::fputs(";1", stdout);
    if (a.italic) std::fputs(";3", stdout);
    if (a.underline) std::printf(";%s", a.underline == 2 ? "4:2" : a.underline == 3 ? "4:3" : "4");
    if (a.blink) std::fputs(";5", stdout);
    if (a.reverse) std::fputs(";7", stdout);
    if (a.conceal) std::fputs(";8", stdout);
    if (a.strike) std::fputs(";9", stdout);
    color(cell.fg, 38); color(cell.bg, 48);
    std::putchar('m');
}

bool sizeOfTerminal(int& rows, int& cols) {
    winsize ws{};
    if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &ws) || !ws.ws_row || !ws.ws_col) return false;
    rows = ws.ws_row; cols = ws.ws_col;
    return true;
}

struct FileStamp {
    ino_t ino = 0;
    off_t size = -1;
    time_t sec = 0;
    long nsec = 0;
    bool operator==(const FileStamp& o) const {
        return ino == o.ino && size == o.size && sec == o.sec && nsec == o.nsec;
    }
    bool operator!=(const FileStamp& o) const { return !(*this == o); }
};

FileStamp statFile(const std::string& p) {
    struct stat st{};
    if (p.empty() || stat(p.c_str(), &st) != 0) return {};
    return {st.st_ino, st.st_size, st.st_mtimespec.tv_sec, st.st_mtimespec.tv_nsec};
}

std::string parentDir(const std::string& p) {
    if (p.empty()) return "";
    auto slash = p.find_last_of('/');
    if (slash == std::string::npos) return ".";
    return slash == 0 ? "/" : p.substr(0, slash);
}

class Display {
    int height, width;
    int kq;
    VTerm* term;
    VTermScreen* screen;
    // The location covered in the previous frame, in terminal cells.
    int noticeRow = -1, noticeCol = 0;
    const std::regex copyMessage{R"(^Copied (?:([0-9]+) characters?|[0-9]+ lines? \(([0-9]+) characters?\))(?: |$))"};

    const char* footerFile = std::getenv("AGY_STATUS_BAR_FILE");
    const char* socket = std::getenv("AGY_STATUS_BAR_SOCKET");
    bool extraRow = false;
    const bool scheduled = footerFile && std::getenv("AGY_STATUS_BAR_REFRESH") &&
                           std::strcmp(std::getenv("AGY_STATUS_BAR_REFRESH"), "1") == 0;
    std::string nativeText, visibleLine, tmuxFormat, appliedFormat;
    FileStamp nativeStamp{}, renewedStamp{};
    int footerWidth = 0;
    long long due = 0, retryAfter = 0;
    int retryDelay = 30;
    int jitter = int((unsigned(getpid()) ^ unsigned(std::time(nullptr))) % 3);
    pid_t renewal = -1;
    bool inFrame = false;
    bool localPending = false;
    bool localTimerArmed = false;
    std::vector<std::string> renewArgs;
    std::vector<std::string> localArgs;
    std::string transcriptPath, sharedQuotaPath;
    FileStamp transcriptStamp{}, quotaStamp{};
    int transcriptFileFd = -1, transcriptDirFd = -1, quotaDirFd = -1;
    std::string transcriptDir, quotaDir;

    void closeWatch(int& fd) {
        if (fd >= 0) { close(fd); fd = -1; }
    }
    bool armVnode(int fd, unsigned int fflags) {
        if (kq < 0 || fd < 0) return false;
        struct kevent ev{};
        EV_SET(&ev, fd, EVFILT_VNODE, EV_ADD | EV_CLEAR, fflags, 0, nullptr);
        return kevent(kq, &ev, 1, nullptr, 0, nullptr) == 0;
    }
    void bindTranscriptWatch() {
        closeWatch(transcriptFileFd);
        std::string dir = parentDir(transcriptPath);
        if (dir != transcriptDir || transcriptDirFd < 0) {
            closeWatch(transcriptDirFd);
            transcriptDir = dir;
            if (!dir.empty()) {
                int fd = open(dir.c_str(), O_EVTONLY);
                if (fd >= 0 && armVnode(fd, NOTE_WRITE | NOTE_RENAME)) transcriptDirFd = fd;
                else if (fd >= 0) close(fd);
            }
        }
        if (!transcriptPath.empty()) {
            int fd = open(transcriptPath.c_str(), O_EVTONLY);
            if (fd >= 0 && armVnode(fd, NOTE_WRITE | NOTE_EXTEND | NOTE_DELETE | NOTE_RENAME | NOTE_ATTRIB))
                transcriptFileFd = fd;
            else if (fd >= 0) close(fd);
        }
    }
    void bindQuotaWatch() {
        std::string dir = parentDir(sharedQuotaPath);
        if (dir == quotaDir && quotaDirFd >= 0) return;
        closeWatch(quotaDirFd);
        quotaDir = dir;
        if (!dir.empty()) {
            int fd = open(dir.c_str(), O_EVTONLY);
            if (fd >= 0 && armVnode(fd, NOTE_WRITE | NOTE_RENAME | NOTE_ATTRIB)) quotaDirFd = fd;
            else if (fd >= 0) close(fd);
        }
    }
    void armLocalDebounce() {
        if (localTimerArmed || !scheduled || localArgs.empty()) return;
        if (kq >= 0) {
            struct kevent ev{};
            EV_SET(&ev, LOCAL_DEBOUNCE_TIMER_ID, EVFILT_TIMER, EV_ADD | EV_ONESHOT, 0, LOCAL_DEBOUNCE_MS, nullptr);
            if (kevent(kq, &ev, 1, nullptr, 0, nullptr) == 0) {
                localTimerArmed = true;
                return;
            }
        }
        if (renewal > 0) localPending = true;
        else spawnWorker(localArgs);
    }
    void spawnWorker(std::vector<std::string>& cmdArgs) {
        if (cmdArgs.empty() || renewal > 0) return;
        std::vector<char*> args;
        for (auto& word : cmdArgs) args.push_back(word.data());
        args.push_back(nullptr);
        posix_spawnattr_t attr;
        posix_spawnattr_init(&attr);
        sigset_t defSigs;
        sigemptyset(&defSigs);
        sigaddset(&defSigs, SIGINT);
        sigaddset(&defSigs, SIGTERM);
        sigaddset(&defSigs, SIGHUP);
        posix_spawnattr_setsigdefault(&attr, &defSigs);
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF);
        posix_spawnattr_setpgroup(&attr, 0);
        posix_spawn_file_actions_t actions;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
        posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
        pid_t pid;
        if (!posix_spawn(&pid, args[0], &actions, &attr, args.data(), environ)) renewal = pid;
        posix_spawn_file_actions_destroy(&actions);
        posix_spawnattr_destroy(&attr);
    }

    void loadFooter() {
        // Each publisher atomically renames a complete record. Unchanged frames
        // need only metadata checks, including while an agy menu is animating.
        FileStamp baseStamp = statFile(footerFile ? footerFile : "");
        const std::string renewed = std::string(footerFile) + ".renewed";
        FileStamp altStamp = scheduled ? statFile(renewed) : FileStamp{};
        if (nativeStamp == baseStamp && renewedStamp == altStamp) {
            if (scheduled) {
                if (transcriptFileFd < 0 && !transcriptPath.empty()) {
                    bindTranscriptWatch();
                    if (transcriptFileFd >= 0 && statFile(transcriptPath) != transcriptStamp) {
                        transcriptStamp = statFile(transcriptPath);
                        armLocalDebounce();
                    }
                }
                if (quotaDirFd < 0 && !sharedQuotaPath.empty()) {
                    bindQuotaWatch();
                    if (quotaDirFd >= 0 && statFile(sharedQuotaPath) != quotaStamp) {
                        localFilesChanged();
                    }
                }
            }
            return;
        }
        nativeStamp = baseStamp; renewedStamp = altStamp;
        std::ifstream input(footerFile);
        std::string columns, base, key, when, format, data, newTranscript, newQuota;
        if (!std::getline(input, columns) || !std::getline(input, base)) {
            nativeText.clear(); visibleLine.clear(); tmuxFormat.clear(); due = 0; return;
        }
        footerWidth = std::atoi(columns.c_str());
        static const std::regex sgr("\x1b\\[[0-9;]*m");
        nativeText = std::regex_replace(base, sgr, "") + "⠀";
        visibleLine = base;
        std::getline(input, key); std::getline(input, when); std::getline(input, format);
        std::getline(input, data);
        std::getline(input, newTranscript);
        std::getline(input, newQuota);
        if (scheduled) {
            if (newTranscript != transcriptPath) {
                transcriptPath = newTranscript;
                transcriptStamp = statFile(transcriptPath);
                bindTranscriptWatch();
            } else if (transcriptFileFd < 0 && !transcriptPath.empty()) {
                bindTranscriptWatch();
                if (transcriptFileFd >= 0) transcriptStamp = statFile(transcriptPath);
            }
            const std::string localQuota = std::string(footerFile) + ".quota";
            if (newQuota == localQuota) newQuota.clear();
            if (newQuota != sharedQuotaPath) {
                sharedQuotaPath = newQuota;
                quotaStamp = statFile(sharedQuotaPath);
                bindQuotaWatch();
            } else if (quotaDirFd < 0 && !sharedQuotaPath.empty()) {
                bindQuotaWatch();
                if (quotaDirFd >= 0) quotaStamp = statFile(sharedQuotaPath);
            }
        }
        if (scheduled && !key.empty()) {
            std::ifstream alt(renewed);
            std::string otherKey, otherLine, otherWhen, otherFormat;
            if (std::getline(alt, otherKey) && otherKey == key && std::getline(alt, otherLine) &&
                std::getline(alt, otherWhen) && std::getline(alt, otherFormat)) {
                visibleLine = otherLine; when = otherWhen; format = otherFormat;
            }
        }
        tmuxFormat = format;
        auto next = scheduled ? std::atoll(when.c_str()) : 0;
        if (next != due) { retryAfter = 0; retryDelay = 30; }
        due = next;
    }
    bool footerTouched = true;

    // agy's custom status occupies the native last row. If a real notice or
    // menu needs that row, let tmux display the metrics for its duration.
    void separateStatus(bool wanted) {
        const bool update = scheduled && wanted && !tmuxFormat.empty() && tmuxFormat != appliedFormat;
        if ((!update && wanted == extraRow) || !socket) return;
        const char* tmux = std::getenv("AGY_STATUS_BAR_TMUX");
        if (!tmux || !*tmux) return;
        std::vector<const char*> args{tmux, "-S", socket, "set-option", "-g"};
        if (update) {
            args.insert(args.end(), {"status-format[0]", tmuxFormat.c_str()});
            if (!extraRow) args.insert(args.end(), {";", "set-option", "-g", "status", "on"});
        } else args.insert(args.end(), {"status", wanted ? "on" : "off"});
        args.push_back(nullptr);
        pid_t pid;
        posix_spawnattr_t attr;
        posix_spawnattr_init(&attr);
        sigset_t defSigs;
        sigemptyset(&defSigs);
        sigaddset(&defSigs, SIGINT);
        sigaddset(&defSigs, SIGTERM);
        sigaddset(&defSigs, SIGHUP);
        posix_spawnattr_setsigdefault(&attr, &defSigs);
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGDEF);
        posix_spawn_file_actions_t actions;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
        posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
        int rc = posix_spawn(&pid, args[0], &actions, &attr, const_cast<char**>(args.data()), environ);
        posix_spawn_file_actions_destroy(&actions);
        posix_spawnattr_destroy(&attr);
        if (rc) return;
        int code;
        while (waitpid(pid, &code, 0) < 0) { if (errno != EINTR) return; }
        if (WIFEXITED(code) && !WEXITSTATUS(code)) { extraRow = wanted; if (update) appliedFormat = tmuxFormat; }
    }
    bool nativeStatus() const {
        for (int x = width - 1; x >= 0; --x) {
            auto ch = at(height - 1, x).chars[0];
            if (ch && ch != ' ') return ch == 0x2800;
        }
        return false;
    }
    bool drawCachedFooter(bool matchNativeText = false) const {
        if (footerWidth != width || visibleLine.empty()) return false;
        if (matchNativeText) {
            // Only recolor the native row that produced this cache entry. A
            // newer status or a real agy warning may already be on screen.
            if (nativeText != text(height - 1)) return false;
        }
        std::fputs("\0337\033[0m", stdout);
        moveTo(height - 1, 0);
        std::fputs("\033[K", stdout);
        output(visibleLine);
        std::fputs("\033[0m\0338", stdout);
        return true;
    }
    VTermScreenCell at(int y, int x) const {
        VTermScreenCell cell{};
        vterm_screen_get_cell(screen, {y, x}, &cell);
        return cell;
    }
    std::string text(int y) const {
        std::string line(size_t(width) * 6 + 1, '\0');
        auto n = vterm_screen_get_text(screen, line.data(), line.size(), {y, y + 1, 0, width});
        line.resize(n);
        while (!line.empty() && line.back() == ' ') line.pop_back();
        return line;
    }
    bool divider(int row) const {
        // Composer borders are full-width light horizontal rules. Transcript
        // separators can be shorter and are not anchors.
        int rules = 0;
        for (int x = 0; x < width; ++x) {
            auto ch = at(row, x).chars[0];
            if (ch == 0x2500 || ch == 0x2501) ++rules;
            else if (ch && ch != ' ') return false;
        }
        return rules >= width - 4;
    }
    int anchor() const {
        if (height < 6 || !divider(height - 2)) return -1;
        for (int y = height - 4; y >= 1; --y) {
            if (at(y + 1, 0).chars[0] == '>' && divider(y)) return y - 1;
        }
        return -1;
    }
    void repaintTail(int row, int x) const {
        if (x && at(row, x).chars[0] == UINT32_MAX) --x;
        moveTo(row, x);
        std::fputs("\033[0m\033[K", stdout);
        for (int col = x; col < width;) {
            auto cell = at(row, col);
            int span = std::max(1, int(cell.width));
            if (cell.chars[0] != UINT32_MAX &&
                (cell.chars[0] || !VTERM_COLOR_IS_DEFAULT_BG(&cell.bg) || cell.attrs.reverse)) {
                moveTo(row, col); style(cell);
                char glyph[64];
                auto n = vterm_screen_get_text(screen, glyph, sizeof(glyph),
                    {row, row + 1, col, std::min(width, col + span)});
                if (n) std::fwrite(glyph, 1, n, stdout);
                else std::putchar(' ');
            }
            col += span;
        }
    }
public:
    Display(int rows, int cols, char** command, int kqueueFd) : height(rows), width(cols), kq(kqueueFd), term(vterm_new(rows, cols)), screen(vterm_obtain_screen(term)) {
        if (scheduled && std::getenv("AGY_STATUS_BAR_RENDERER")) {
            std::string renderer = std::getenv("AGY_STATUS_BAR_RENDERER");
            localArgs = {renderer, "--refresh-local"};
            renewArgs = {renderer, "--refresh-expired", command[0]};
            // The official usage query must inherit session-specific settings.
            for (int i = 1; command[i]; ++i) {
                std::string arg = command[i];
                if (arg == "--settings" || arg == "-settings") {
                    if (command[i+1]) { renewArgs.emplace_back("--settings"); renewArgs.emplace_back(command[++i]); }
                } else if (arg.rfind("--settings=", 0) == 0 || arg.rfind("-settings=", 0) == 0) {
                    renewArgs.push_back(arg);
                }
            }
        }
        vterm_set_utf8(term, 1);
        vterm_screen_enable_altscreen(screen, 1);
        static const VTermScreenCallbacks callbacks = [] {
            VTermScreenCallbacks cb{};
            cb.damage = [](VTermRect rect, void* user) {
                auto& display = *static_cast<Display*>(user);
                if (rect.end_row >= display.height) display.footerTouched = true;
                return 1;
            };
            return cb;
        }();
        vterm_screen_set_callbacks(screen, &callbacks, this);
        vterm_screen_set_damage_merge(screen, VTERM_DAMAGE_ROW);
        vterm_screen_reset(screen, 1);
        vterm_output_set_callback(term, [](const char*, size_t, void*) {}, nullptr);
    }
    ~Display() {
        closeWatch(transcriptFileFd);
        closeWatch(transcriptDirFd);
        closeWatch(quotaDirFd);
        if (renewal > 0) {
            // The metadata CLI inherits the renewal worker's process group.
            kill(-renewal, SIGKILL);
            while (waitpid(renewal, nullptr, 0) < 0 && errno == EINTR) {}
        }
        vterm_free(term);
    }
    long long nextDeadline() const {
        if (renewArgs.empty() || !due || renewal > 0) return 0;
        long long baseDue = due + (!sharedQuotaPath.empty() ? jitter : 0);
        return std::max(baseDue, retryAfter);
    }
    void renewIfDue() {
        loadFooter();
        auto now = std::time(nullptr);
        auto target = nextDeadline();
        if (!target || now < target) return;
        retryAfter = now + retryDelay;
        retryDelay = std::min(600, retryDelay * 2);
        spawnWorker(renewArgs);
    }
    void localFilesChanged() {
        if (!scheduled || localArgs.empty()) return;
        bool transcriptDirty = false;
        bool quotaDirty = false;
        if (!transcriptPath.empty()) {
            auto cur = statFile(transcriptPath);
            if (cur != transcriptStamp) {
                bool rebound = cur.ino != transcriptStamp.ino;
                transcriptStamp = cur;
                if (rebound || transcriptFileFd < 0) bindTranscriptWatch();
                transcriptDirty = true;
            }
        }
        if (!sharedQuotaPath.empty()) {
            auto cur = statFile(sharedQuotaPath);
            if (cur != quotaStamp) {
                quotaStamp = cur;
                quotaDirty = true;
            }
        }
        if (!transcriptDirty && !quotaDirty) return;
        if (transcriptDirty) {
            armLocalDebounce();
            return;
        }
        if (renewal > 0) { localPending = true; return; }
        spawnWorker(localArgs);
    }
    void localDebounceFired() {
        localTimerArmed = false;
        if (!scheduled || localArgs.empty()) return;
        if (!transcriptPath.empty()) {
            auto cur = statFile(transcriptPath);
            bool rebound = cur.ino != transcriptStamp.ino;
            transcriptStamp = cur;
            if (rebound || transcriptFileFd < 0) bindTranscriptWatch();
        }
        if (!sharedQuotaPath.empty()) quotaStamp = statFile(sharedQuotaPath);
        if (renewal > 0) { localPending = true; return; }
        spawnWorker(localArgs);
    }
    void renewalEnded() {
        if (renewal < 0 || waitpid(renewal, nullptr, WNOHANG) != renewal) return;
        renewal = -1;
        if (!sharedQuotaPath.empty()) quotaStamp = statFile(sharedQuotaPath);
        if (!transcriptPath.empty() && statFile(transcriptPath) != transcriptStamp) {
            armLocalDebounce();
        }
        loadFooter();
        footerTouched = true;
        if (!inFrame) {
            if (noticeRow >= 0 || nativeStatus()) {
                output(beginFrame);
                drawCachedFooter(noticeRow < 0);
                output(endFrame);
                std::fflush(stdout);
            }
            if (extraRow) separateStatus(true);
        }
        if (localPending) {
            localPending = false;
            if (!transcriptPath.empty()) transcriptStamp = statFile(transcriptPath);
            if (!sharedQuotaPath.empty()) quotaStamp = statFile(sharedQuotaPath);
            spawnWorker(localArgs);
        }
    }
    void forward(const char* data, size_t len) {
        vterm_input_write(term, data, len);
        std::fwrite(data, 1, len, stdout);
    }
    void begin() {
        inFrame = true;
        output(beginFrame);
        if (noticeRow >= 0) {
            std::fputs("\0337", stdout);
            repaintTail(noticeRow, noticeCol);
            repaintTail(height - 1, 0);
            footerTouched = true;
            std::fputs("\0338", stdout);
            noticeRow = -1;
        }
        int rows, cols;
        if (sizeOfTerminal(rows, cols) && (rows != height || cols != width)) {
            height = rows; width = cols;
            vterm_set_size(term, height, width);
        }
    }
    void finish() {
        // Look at the actual last row, including incremental updates. Text with
        // the same wording in the conversation or clipboard never triggers this.
        if (width >= 18 && at(height - 1, 0).chars[0] == 'C') {
            auto last = text(height - 1);
            std::smatch match;
            if (std::regex_search(last, match, copyMessage)) {
                int row = anchor();
                std::string count = match[1].matched ? match[1].str() : match[2].str();
                std::string label = "copied " + count + (count == "1" ? " char" : " chars");
                if (width >= int(label.size()) + 16) label += " to clipboard";
                const std::string hint = " · turn off auto-copy in /config";
                int cells = int(label.size());
                // The middle dot is two UTF-8 bytes and one terminal cell.
                if (width >= cells + int(hint.size()) + 3) {
                    label += hint; cells += int(hint.size()) - 1;
                }
                if (row >= 0 && cells + 2 <= width) {
                    noticeRow = row; noticeCol = width - 2 - cells;
                    std::fputs("\0337\033[0m", stdout);
                    moveTo(height - 1, 0); std::fputs("\033[K", stdout);
                    // Clear from the start of any wide glyph crossed by the label.
                    int eraseFrom = noticeCol;
                    if (eraseFrom && at(noticeRow, eraseFrom).chars[0] == UINT32_MAX) --eraseFrom;
                    moveTo(noticeRow, eraseFrom); std::fputs("\033[K", stdout);
                    moveTo(noticeRow, noticeCol); std::fputs("\033[38;2;179;186;240m", stdout);
                    output(label);
                    std::fputs("\0338", stdout);
                }
            }
        }
        vterm_screen_flush_damage(screen);
        inFrame = false;
        if (footerFile) {
            if (footerTouched || noticeRow >= 0 || extraRow || nativeText.empty()) loadFooter();
            if (noticeRow >= 0) separateStatus(!drawCachedFooter());
            else if (nativeStatus()) {
                // agy can quantize custom SGR colors to 256 entries. Replay the
                // original styled line on damage, using tmux's negotiated RGB.
                if (footerTouched) drawCachedFooter(true);
                separateStatus(false);
            }
            else if (access(footerFile, R_OK) == 0) separateStatus(true);
        }
        footerTouched = false;
        output(endFrame);
    }
};
}

static int runDirect(char** command) {
    execvp(*command, command);
    return 127;
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    int master, slave;
    winsize geometry{};
    termios proxyMode{};
    if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &geometry) || tcgetattr(STDOUT_FILENO, &proxyMode))
        return runDirect(argv + 1);
    // Keep the original controlling terminal for stdin, signals and mouse input.
    // The outer terminal already applies OPOST; the output PTY must not repeat it.
    cfmakeraw(&proxyMode);
    if (openpty(&master, &slave, nullptr, &proxyMode, &geometry)) return runDirect(argv + 1);
    auto restoreSignals = [] {
        signal(SIGINT, SIG_DFL);
        signal(SIGTERM, SIG_DFL);
        signal(SIGHUP, SIG_DFL);
    };
    // Ignore SIGINT in the proxy so Ctrl+C reaches the foreground child agy;
    // ignore SIGTERM/SIGHUP before registering kqueue EVFILT_SIGNAL watches.
    signal(SIGINT, SIG_IGN);
    signal(SIGTERM, SIG_IGN);
    signal(SIGHUP, SIG_IGN);

    int events = kqueue();
    struct kevent watches[5];
    EV_SET(&watches[0], master, EVFILT_READ, EV_ADD, 0, 0, nullptr);
    EV_SET(&watches[1], SIGWINCH, EVFILT_SIGNAL, EV_ADD, 0, 0, nullptr);
    EV_SET(&watches[2], SIGCHLD, EVFILT_SIGNAL, EV_ADD, 0, 0, nullptr);
    EV_SET(&watches[3], SIGTERM, EVFILT_SIGNAL, EV_ADD, 0, 0, nullptr);
    EV_SET(&watches[4], SIGHUP, EVFILT_SIGNAL, EV_ADD, 0, 0, nullptr);
    if (events < 0 || kevent(events, watches, 5, nullptr, 0, nullptr) < 0) {
        restoreSignals();
        close(master); close(slave);
        if (events >= 0) close(events);
        return runDirect(argv + 1);
    }

    pid_t child = fork();
    if (child < 0) {
        restoreSignals();
        close(events); close(master); close(slave);
        return runDirect(argv + 1);
    }
    if (!child) {
        restoreSignals();
        close(events); close(master);
        dup2(slave, STDOUT_FILENO); dup2(slave, STDERR_FILENO); close(slave);
        execvp(argv[1], argv + 1);
        _exit(127);
    }
    close(slave);

    bool childExited = false;
    int childStatus = 0;
    int termSignal = 0;
    {
        int rows = 24, cols = 80;
        sizeOfTerminal(rows, cols);
        Display display(rows, cols, argv + 1, events);
        std::array<char, 32768> buf{};
        std::string pending;
        auto consume = [&](const char* data, size_t len) {
            pending.append(data, len);
            size_t pos = 0;
            while (pos < pending.size()) {
                auto esc = pending.find('\033', pos);
                if (esc == std::string::npos) esc = pending.size();
                if (esc > pos) display.forward(pending.data() + pos, esc - pos);
                pos = esc;
                if (pos == pending.size()) break;
                size_t available = std::min(markerSize, pending.size() - pos);
                const char* ptr = pending.data() + pos;
                bool start = !std::memcmp(ptr, beginFrame, available);
                bool end = !std::memcmp(ptr, endFrame, available);
                if ((start || end) && available < markerSize) break;
                if (start || end) {
                    if (start) display.begin(); else display.finish();
                    pos += markerSize;
                } else {
                    // Pass non-marker control sequences intact to the VT parser.
                    auto next = pending.find('\033', pos + 1);
                    if (next == std::string::npos) next = pending.size();
                    display.forward(ptr, next - pos);
                    pos = next;
                }
            }
            pending.erase(0, pos);
        };

        long long armed = 0;
        for (;;) {
            struct kevent event;
            auto next = display.nextDeadline();
            timespec fallback{};
            const timespec* wait = nullptr;
            if (next != armed) {
                // The service gives wall-clock reset times. A one-shot continuous
                // timer delivers an overdue event on wake without polling the Mac.
                struct kevent change;
                EV_SET(&change, RENEW_TIMER_ID, EVFILT_TIMER, next ? EV_ADD | EV_ONESHOT : EV_DELETE,
                       NOTE_SECONDS | NOTE_ABSOLUTE | NOTE_MACH_CONTINUOUS_TIME, next, nullptr);
                if (kevent(events, &change, 1, nullptr, 0, nullptr) == 0 || (!next && errno == ENOENT)) armed = next;
                else if (next) {
                    fallback = {std::max(0LL, next - std::time(nullptr)), 0};
                    wait = &fallback;
                }
            }
            int ready = kevent(events, nullptr, 0, &event, 1, wait);
            if (!ready) { display.renewIfDue(); continue; }
            if (ready < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (event.filter == EVFILT_TIMER) {
                if (event.ident == LOCAL_DEBOUNCE_TIMER_ID) display.localDebounceFired();
                else { armed = 0; display.renewIfDue(); }
                continue;
            }
            if (event.filter == EVFILT_VNODE) { display.localFilesChanged(); continue; }
            if (event.filter == EVFILT_SIGNAL) {
                if (event.ident == SIGTERM || event.ident == SIGHUP) {
                    termSignal = int(event.ident);
                    kill(child, termSignal);
                    break;
                }
                if (event.ident == SIGCHLD) {
                    display.renewalEnded();
                    if (!childExited && waitpid(child, &childStatus, WNOHANG) == child) {
                        childExited = true;
                        // Drain any remaining buffered bytes even if a grandchild keeps slave open.
                        int fl = fcntl(master, F_GETFL, 0);
                        if (fl >= 0) fcntl(master, F_SETFL, fl | O_NONBLOCK);
                        for (int drained = 0; drained < 256; ++drained) {
                            ssize_t n = read(master, buf.data(), buf.size());
                            if (n > 0) consume(buf.data(), size_t(n));
                            else if (n < 0 && errno == EINTR) continue;
                            else break;
                        }
                        break;
                    }
                    continue;
                }
                if (!ioctl(STDOUT_FILENO, TIOCGWINSZ, &geometry)) {
                    ioctl(master, TIOCSWINSZ, &geometry);
                    kill(child, SIGWINCH);
                }
                continue;
            }
            ssize_t n = read(master, buf.data(), buf.size());
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) break;
            consume(buf.data(), size_t(n));
            if (std::fflush(stdout) != 0) { kill(child, SIGHUP); break; }
        }
        if (!pending.empty()) display.forward(pending.data(), pending.size());
        std::fflush(stdout);
    }
    close(events); close(master);
    if (!childExited) {
        if (termSignal) {
            for (int i = 0; i < 100; ++i) {
                pid_t r = waitpid(child, &childStatus, WNOHANG);
                if (r == child) { childExited = true; break; }
                if (r < 0 && errno != EINTR) break;
                usleep(20000);
            }
            if (!childExited) return 128 + termSignal;
        } else {
            while (waitpid(child, &childStatus, 0) < 0) { if (errno != EINTR) return 1; }
            childExited = true;
        }
    }
    return WIFEXITED(childStatus) ? WEXITSTATUS(childStatus) : 128 + WTERMSIG(childStatus);
}

/* License for the statically linked libvterm library:
The MIT License

Copyright (c) 2008 Paul Evans <leonerd@leonerd.org.uk>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
