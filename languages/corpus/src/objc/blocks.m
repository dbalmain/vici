#import <Foundation/Foundation.h>

typedef void (^Completion)(BOOL success, NSError *_Nullable error);
typedef NSInteger (^Transform)(NSInteger);

@interface Loader : NSObject
- (void)loadURL:(NSURL *)url completion:(Completion)completion;
@end

@implementation Loader

- (void)loadURL:(NSURL *)url completion:(Completion)completion {
    __weak typeof(self) weakSelf = self;
    __block NSInteger attempts = 0;
    dispatch_async(dispatch_get_main_queue(), ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        attempts += 1;
        if (strongSelf == nil) {
            completion(NO, nil);
            return;
        }
        completion(YES, nil);
    });
}

@end

NSArray *mapAll(NSArray<NSNumber *> *input, Transform transform) {
    NSMutableArray *output = [NSMutableArray arrayWithCapacity:input.count];
    [input enumerateObjectsUsingBlock:^(NSNumber *obj, NSUInteger idx, BOOL *stop) {
        [output addObject:@(transform(obj.integerValue))];
    }];
    return output;
}
