#import <Foundation/Foundation.h>
#import "Shape.h"
@import UIKit;

@class Renderer;
@protocol Drawable;

/// A point in two dimensions.
@interface Point2D : NSObject <NSCopying, Drawable>

@property (nonatomic, assign) CGFloat x;
@property (nonatomic, assign) CGFloat y;
@property (nonatomic, copy, nullable) NSString *label;
@property (nonatomic, weak) id<Drawable> delegate;
@property (class, readonly) Point2D *origin;

+ (instancetype)pointWithX:(CGFloat)x y:(CGFloat)y;
- (instancetype)initWithX:(CGFloat)x y:(CGFloat)y NS_DESIGNATED_INITIALIZER;
- (CGFloat)distanceTo:(Point2D *)other;
- (void)moveBy:(CGFloat)dx :(CGFloat)dy;

@end
