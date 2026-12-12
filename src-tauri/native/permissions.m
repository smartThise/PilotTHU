// One-shot Core Location and notification authorization, adapted from OneTHU.
#import <CoreLocation/CoreLocation.h>
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <TargetConditionals.h>
#if TARGET_OS_IOS
#import <UIKit/UIKit.h>
#endif
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>

static uint32_t dockBadgeCount;
static bool requestedDockBadge;

static void updateDockBadge(UNUserNotificationCenter *center) {
    // Callers check that the notification center implements this selector.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
    [center setBadgeCount:dockBadgeCount withCompletionHandler:^(NSError *error) {
        if (error != nil) NSLog(@"PilotTHU Dock badge update failed (%ld)", (long)error.code);
    }];
#pragma clang diagnostic pop
}

bool pilotthu_set_dock_badge(uint32_t count) {
    if (NSBundle.mainBundle.bundleIdentifier.length == 0) return false;
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    if ([center respondsToSelector:@selector(setBadgeCount:withCompletionHandler:)]) {
        dockBadgeCount = count;
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (settings.badgeSetting == UNNotificationSettingEnabled) {
                    updateDockBadge(center);
                } else if (dockBadgeCount > 0 && !requestedDockBadge &&
                           settings.authorizationStatus != UNAuthorizationStatusDenied) {
                    requestedDockBadge = true;
                    [center requestAuthorizationWithOptions:UNAuthorizationOptionBadge
                                          completionHandler:^(BOOL granted, NSError *error) {
                        if (granted && error == nil) {
                            dispatch_async(dispatch_get_main_queue(), ^{ updateDockBadge(center); });
                        }
                    }];
                }
            });
        }];
        return true;
    }
    NSDockTile *tile = NSApp.dockTile;
    if (tile == nil) return false;
    tile.badgeLabel = count == 0 ? nil : [NSString stringWithFormat:@"%u", count];
    return true;
}
#endif
#include <math.h>

enum {
    PermissionGranted = 1, PermissionPrompt = 0, PermissionDenied = -1,
    PermissionRestricted = -2, PermissionOff = -3, PermissionUnavailable = -4
};

static int locationStatus(CLAuthorizationStatus status) {
    switch (status) {
#if TARGET_OS_IOS
        case kCLAuthorizationStatusAuthorizedWhenInUse: return PermissionGranted;
#endif
        case kCLAuthorizationStatusAuthorizedAlways: return PermissionGranted;
        case kCLAuthorizationStatusDenied: return PermissionDenied;
        case kCLAuthorizationStatusRestricted: return PermissionRestricted;
        case kCLAuthorizationStatusNotDetermined: return PermissionPrompt;
    }
    return PermissionUnavailable;
}

@interface PilotLocator : NSObject <CLLocationManagerDelegate>
@property (nonatomic, strong) CLLocation *position;
@property (nonatomic) BOOL completed;
@property (nonatomic) BOOL requested;
@property (nonatomic) int result;
#if TARGET_OS_IOS
@property (nonatomic, strong) dispatch_semaphore_t done;
#endif
- (void)complete:(int)status;
@end

@implementation PilotLocator
- (void)complete:(int)status {
    if (self.completed) return;
    self.result = status;
    self.completed = YES;
#if TARGET_OS_IOS
    dispatch_semaphore_signal(self.done);
#endif
}
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    if (self.completed) return;
    int status = locationStatus(manager.authorizationStatus);
    if (status == PermissionGranted && !self.requested) {
        self.requested = YES;
        [manager requestLocation];
    } else if (status < 0) {
        [self complete:status];
    }
}

- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations {
    if (self.completed) return;
    for (CLLocation *location in locations.reverseObjectEnumerator) {
        if (CLLocationCoordinate2DIsValid(location.coordinate) && location.horizontalAccuracy >= 0 &&
            fabs([location.timestamp timeIntervalSinceNow]) <= 60.0) {
            self.position = location;
            [self complete:PermissionGranted];
            return;
        }
    }
}

- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error {
    if (self.completed) return;
    [self complete:([error.domain isEqualToString:kCLErrorDomain] && error.code == kCLErrorDenied
        ? PermissionDenied : PermissionUnavailable)];
}
@end

int pilotthu_location_status(void) {
    @autoreleasepool {
        if (!CLLocationManager.locationServicesEnabled) return PermissionOff;
#if TARGET_OS_IOS
        __block int current;
        dispatch_sync(dispatch_get_main_queue(), ^{ current = locationStatus([[CLLocationManager alloc] init].authorizationStatus); });
        return current;
#else
        return locationStatus([[CLLocationManager alloc] init].authorizationStatus);
#endif
    }
}

int pilotthu_location_read(double *latitude, double *longitude) {
    @autoreleasepool {
        if (!CLLocationManager.locationServicesEnabled) return PermissionOff;
#if TARGET_OS_IOS
        __block CLLocationManager *manager;
        PilotLocator *locator = [[PilotLocator alloc] init];
        locator.done = dispatch_semaphore_create(0);
        dispatch_sync(dispatch_get_main_queue(), ^{
            manager = [[CLLocationManager alloc] init];
            manager.delegate = locator;
            manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
            int initial = locationStatus(manager.authorizationStatus);
            if (initial == PermissionPrompt) [manager requestWhenInUseAuthorization];
            else [locator locationManagerDidChangeAuthorization:manager];
        });
        dispatch_semaphore_wait(locator.done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC));
        __block int result;
        dispatch_sync(dispatch_get_main_queue(), ^{
            manager.delegate = nil;
            int current = locationStatus(manager.authorizationStatus);
            result = locator.completed ? locator.result : current == PermissionGranted ? PermissionUnavailable : current;
            if (result == PermissionGranted) {
                *latitude = locator.position.coordinate.latitude;
                *longitude = locator.position.coordinate.longitude;
            }
            manager = nil;
        });
        return result;
#else
        CLLocationManager *manager = [[CLLocationManager alloc] init];
        int initial = locationStatus(manager.authorizationStatus);
        if (initial < 0) return initial;

        PilotLocator *locator = [[PilotLocator alloc] init];
        locator.result = PermissionUnavailable;
        manager.delegate = locator;
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
        if (initial == PermissionPrompt) [manager requestWhenInUseAuthorization];
        else [locator locationManagerDidChangeAuthorization:manager];

        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:initial == PermissionPrompt ? 90.0 : 15.0];
        NSDate *fixDeadline = nil;
        while (!locator.completed && deadline.timeIntervalSinceNow > 0) {
            if (locator.requested && fixDeadline == nil) fixDeadline = [NSDate dateWithTimeIntervalSinceNow:15.0];
            if (fixDeadline != nil && fixDeadline.timeIntervalSinceNow <= 0) break;
            if (![[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.1]]) {
                [NSThread sleepForTimeInterval:0.1];
            }
        }
        manager.delegate = nil;
        if (!locator.completed) {
            int current = locationStatus(manager.authorizationStatus);
            return current == PermissionGranted ? PermissionUnavailable : current;
        }
        if (locator.result == PermissionGranted) {
            *latitude = locator.position.coordinate.latitude;
            *longitude = locator.position.coordinate.longitude;
        }
        return locator.result;
#endif
    }
}

static UNUserNotificationCenter *notificationCenter(void) {
    if (NSBundle.mainBundle.bundleIdentifier.length == 0) return nil;
    return UNUserNotificationCenter.currentNotificationCenter;
}

static int notificationStatus(UNUserNotificationCenter *center) {
    if (center == nil) return PermissionUnavailable;
    __block int status = PermissionUnavailable;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        switch (settings.authorizationStatus) {
            case UNAuthorizationStatusNotDetermined: status = PermissionPrompt; break;
            case UNAuthorizationStatusDenied: status = PermissionDenied; break;
            case UNAuthorizationStatusAuthorized:
            case UNAuthorizationStatusProvisional:
#if TARGET_OS_IOS
            case UNAuthorizationStatusEphemeral:
#endif
                status = PermissionGranted; break;
        }
        dispatch_semaphore_signal(done);
    }];
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) == 0
        ? status : PermissionUnavailable;
}

int pilotthu_notification_permission(bool request) {
    @autoreleasepool {
        UNUserNotificationCenter *center = notificationCenter();
        int current = notificationStatus(center);
        if (!request || current != PermissionPrompt) return current;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound |
                                         UNAuthorizationOptionBadge;
        [center requestAuthorizationWithOptions:options
                            completionHandler:^(BOOL granted, NSError *error) {
            (void)granted;
            (void)error;
            dispatch_semaphore_signal(done);
        }];
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC));
        return notificationStatus(center);
    }
}

@interface PilotNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation PilotNotificationDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
                      UNNotificationPresentationOptionSound);
}
@end

bool pilotthu_notification_test(void) {
    @autoreleasepool {
        UNUserNotificationCenter *center = notificationCenter();
        if (notificationStatus(center) != PermissionGranted) return false;
        static PilotNotificationDelegate *delegate;
        static dispatch_once_t once;
        dispatch_once(&once, ^{ delegate = [[PilotNotificationDelegate alloc] init]; });
        center.delegate = delegate;
        UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
        content.title = @"PilotTHU";
        content.body = @"本地通知已就绪 · Local notifications are ready.";
        content.sound = UNNotificationSound.defaultSound;
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:@"pilotthu.test"
                                                                              content:content trigger:nil];
        __block BOOL accepted = NO;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
            accepted = error == nil;
            dispatch_semaphore_signal(done);
        }];
        return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) == 0 && accepted;
    }
}

#if TARGET_OS_IOS
bool pilotthu_open_settings(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [UIApplication.sharedApplication openURL:[NSURL URLWithString:UIApplicationOpenSettingsURLString]
                                         options:@{} completionHandler:nil];
    });
    return true;
}
#endif
