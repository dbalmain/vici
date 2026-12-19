#import <Foundation/Foundation.h>

typedef enum : NSInteger {
    DirectionNorth,
    DirectionSouth = 2,
    DirectionEast,
} Direction;

typedef enum : NSUInteger {
    FlagNone = 0,
    FlagBold = 1 << 0,
    FlagItalic = 1 << 1,
} Flags;

static NSString *const kKey = @"key";

int run(NSArray *items) {
    for (id item in items) {
        if ([item isKindOfClass:[NSString class]]) {
            continue;
        }
    }
    @autoreleasepool {
        @try {
            @throw [NSException exceptionWithName:@"Bad" reason:@"why" userInfo:nil];
        } @catch (NSException *e) {
            NSLog(@"%@", e.reason);
        } @finally {
            NSLog(@"done");
        }
    }
    @synchronized (items) {
        switch (items.count) {
        case 0:
            return 0;
        default:
            break;
        }
    }
    if (@available(iOS 14, macOS 11, *)) {
        return 1;
    }
    return (int)items.count;
}
