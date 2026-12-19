#import "Point2D.h"

@interface Point2D ()
@property (nonatomic, readwrite) NSInteger moves;
@end

@implementation Point2D {
    NSUInteger _hash;
    BOOL _dirty;
}

@synthesize label = _label;
@dynamic delegate;

+ (instancetype)pointWithX:(CGFloat)x y:(CGFloat)y {
    return [[self alloc] initWithX:x y:y];
}

- (instancetype)initWithX:(CGFloat)x y:(CGFloat)y {
    self = [super init];
    if (self) {
        _x = x;
        _y = y;
        _dirty = YES;
    }
    return self;
}

- (CGFloat)distanceTo:(Point2D *)other {
    CGFloat dx = self.x - other.x;
    CGFloat dy = self.y - other.y;
    return sqrt(dx * dx + dy * dy);
}

- (void)moveBy:(CGFloat)dx :(CGFloat)dy {
    self.x += dx;
    self.y += dy;
    self.moves++;
}

- (id)copyWithZone:(nullable NSZone *)zone {
    return [Point2D pointWithX:self.x y:self.y];
}

@end
