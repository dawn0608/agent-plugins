#import <CoreServices/CoreServices.h>
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

static void registerSelf(BOOL force) {
    NSURL *bundleURL = NSBundle.mainBundle.bundleURL;
    if (bundleURL) {
        LSRegisterURL((__bridge CFURLRef)bundleURL, force ? true : false);
    }
}

static void deliverNotice(UNUserNotificationCenter *center, NSDictionary *notice, BOOL retried) {
    [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
        completionHandler:^(BOOL granted, NSError *error) {
            if (!granted || error) {
                if (!retried && error &&
                    [error.domain isEqualToString:UNErrorDomain] &&
                    error.code == UNErrorCodeNotificationsNotAllowed) {
                    registerSelf(YES);
                    deliverNotice(center, notice, YES);
                    return;
                }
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
}

int main(void) {
    @autoreleasepool {
        NSData *input = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
        NSDictionary *notice = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        if (![notice isKindOfClass:NSDictionary.class] ||
            ![notice[@"title"] isKindOfClass:NSString.class] ||
            ![notice[@"body"] isKindOfClass:NSString.class]) return 2;
        registerSelf(NO);
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        deliverNotice(center, notice, NO);
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:120.0]];
    }
    return 1;
}
