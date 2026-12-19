#import <CoreServices/CoreServices.h>
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <dispatch/dispatch.h>

static void registerSelf(BOOL force) {
    NSURL *bundleURL = NSBundle.mainBundle.bundleURL;
    if (bundleURL) {
        LSRegisterURL((__bridge CFURLRef)bundleURL, force ? true : false);
    }
}

static void deliverNotice(
    UNUserNotificationCenter *center,
    NSDictionary *notice,
    BOOL retried,
    void (^finish)(int status, NSString *message)
) {
    [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
        completionHandler:^(BOOL granted, NSError *error) {
            if (!granted || error) {
                if (!retried && error &&
                    [error.domain isEqualToString:UNErrorDomain] &&
                    error.code == UNErrorCodeNotificationsNotAllowed) {
                    registerSelf(YES);
                    deliverNotice(center, notice, YES, finish);
                    return;
                }
                finish(1, error ? error.localizedDescription : @"permission unavailable");
                return;
            }
            UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
            content.title = notice[@"title"];
            content.body = notice[@"body"];
            content.threadIdentifier = @"antigravity-cli";
            NSString *soundFile = nil;
            for (NSString *ext in @[@"wav", @"caf", @"aiff"]) {
                if ([NSBundle.mainBundle pathForResource:@"Notify" ofType:ext]) {
                    soundFile = [@"Notify." stringByAppendingString:ext];
                    break;
                }
            }
            content.sound = soundFile
                ? [UNNotificationSound soundNamed:soundFile]
                : [UNNotificationSound defaultSound];
            UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:
                NSUUID.UUID.UUIDString content:content trigger:nil];
            [center addNotificationRequest:request withCompletionHandler:^(NSError *sendError) {
                finish(sendError ? 1 : 0,
                       sendError ? (sendError.localizedDescription ?: @"delivery failed") : @"accepted");
            }];
        }];
}

int main(void) {
    @autoreleasepool {
        NSData *input = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
        NSDictionary *notice = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        if (![notice isKindOfClass:NSDictionary.class] ||
            ![notice[@"title"] isKindOfClass:NSString.class] ||
            ![notice[@"body"] isKindOfClass:NSString.class]) {
            return 2;
        }
        registerSelf(NO);
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int exitStatus = 1;
        __block NSString *resultMessage = nil;
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        deliverNotice(center, notice, NO, ^(int status, NSString *message) {
            exitStatus = status;
            resultMessage = message;
            dispatch_semaphore_signal(done);
        });
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 120LL * NSEC_PER_SEC)) != 0) {
            puts("timed out");
            fflush(stdout);
            return 1;
        }
        puts(resultMessage.UTF8String ?: "unknown error");
        fflush(stdout);
        return exitStatus;
    }
}
