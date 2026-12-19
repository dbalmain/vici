#import <Foundation/Foundation.h>

struct Pair {
    int left;
    int *right;
};

@interface Downloader : NSObject {
    int counts[4];
    NSString *names[2];
}
@property (nonatomic, copy) void (^onDone)(BOOL ok);
@property (nonatomic, getter=isVisible) BOOL visible;
@property (nonatomic, strong) NSString *title;
- (void)URLSession:(NSURLSession *)session didFinish:(BOOL)ok;
@end

void run(void (^handler)(BOOL ok));
