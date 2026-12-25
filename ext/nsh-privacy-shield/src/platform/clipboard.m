#import <UIKit/UIKit.h>
#include <stdbool.h>

// Accessed only on the UIKit thread. Never retain the copied text.
static NSInteger ownedChange = -1;

bool fresnica_private_clipboard(const unsigned char *bytes, size_t length) {
    __block bool ok = false;
    void (^perform)(void) = ^{
        UIPasteboard *board = UIPasteboard.generalPasteboard;
        if (!board) return;
        if (!bytes) {
            if (ownedChange >= 0 && board.changeCount == ownedChange) {
                board.items = @[];
                ok = true;
            }
            ownedChange = -1;
            return;
        }
        NSString *value = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        if (!value.length) return;
        NSInteger before = board.changeCount;
        [board setItems:@[@{@"public.utf8-plain-text":value}] options:@{
            UIPasteboardOptionLocalOnly:@YES,
            UIPasteboardOptionExpirationDate:[NSDate dateWithTimeIntervalSinceNow:30]
        }];
        if (board.changeCount != before) {
            ownedChange = board.changeCount;
            ok = true;
        }
    };
    if (NSThread.isMainThread) perform();
    else dispatch_sync(dispatch_get_main_queue(), perform);
    return ok;
}
