#import <Foundation/Foundation.h>

@interface Box<__covariant ObjectType> : NSObject
@property (nonatomic, strong, nullable) ObjectType value;
- (instancetype)initWithValue:(nullable ObjectType)value;
- (__kindof NSObject *)anyValue;
@end

@implementation Box
- (instancetype)initWithValue:(id)value {
    if ((self = [super init])) {
        _value = value;
    }
    return self;
}
- (__kindof NSObject *)anyValue {
    return self.value;
}
@end

void useBoxes(void) {
    Box<NSString *> *box = [[Box alloc] initWithValue:@"x"];
    NSString *s = box.value;
    const char *type = @encode(int);
    NSLog(@"%@ %s", s, type);
}
