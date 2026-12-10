#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

int main(void) {
    @autoreleasepool {
        NSData *input = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
        NSDictionary *notice = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        if (![notice isKindOfClass:NSDictionary.class] ||
            ![notice[@"title"] isKindOfClass:NSString.class] ||
            ![notice[@"body"] isKindOfClass:NSString.class]) return 2;
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
            completionHandler:^(BOOL granted, NSError *error) {
                if (!granted || error) {
                    puts(error ? error.localizedDescription.UTF8String : "permission unavailable");
                    exit(1);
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
                    puts(sendError ? "delivery failed" : "accepted"); exit(sendError ? 1 : 0);
                }];
            }];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:120.0]];
    }
    return 1;
}
