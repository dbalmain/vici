#import <Foundation/Foundation.h>

void literals(void) {
    NSString *name = @"world";
    NSString *greeting = [NSString stringWithFormat:@"Hello, %@!\n", name];
    NSNumber *answer = @42;
    NSNumber *pi = @3.14159;
    NSNumber *flag = @YES;
    NSNumber *sum = @(1 + 2);
    NSArray<NSString *> *names = @[@"a", @"b", name];
    NSDictionary<NSString *, NSNumber *> *ages = @{@"ann": @31, @"bob": @27};
    char c = 'x';
    const char *raw = "plain C string";
    id nothing = nil;
    Class cls = Nil;
    SEL action = @selector(moveBy::);
    BOOL off = NO;
    NSLog(@"%@ %@ %@ %@ %@ %@ %c %s %@ %@ %d", greeting, answer, pi, flag,
          sum, names[0], c, raw, nothing, ages[@"ann"], off);
    (void)cls;
    (void)action;
}
