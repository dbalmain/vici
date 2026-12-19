#import <Foundation/Foundation.h>

@protocol Drawable <NSObject>
@required
- (void)drawInContext:(CGContextRef)context;
@optional
- (BOOL)isVisible;
@property (nonatomic, readonly) CGRect bounds;
@end

@interface NSString (Shouting)
- (NSString *)shout;
@end

@implementation NSString (Shouting)
- (NSString *)shout {
    return [[self uppercaseString] stringByAppendingString:@"!"];
}
@end

@compatibility_alias Text NSString;
