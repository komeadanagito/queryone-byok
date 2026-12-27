//! Exercises selection and cancellation in the real AppKit modal loop.
#import "../src/search.m"

static void checkSearch(BOOL cancel) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        NSWindow *window = NSApp.modalWindow;
        QOSearch *controller = (id)window.delegate;
        NSSearchField *field = window.contentView.subviews.firstObject;
        assert([field isKindOfClass:NSSearchField.class]);
        field.stringValue = @"项目";
        [controller controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification
                                                                       object:field]];
        assert(controller.table.numberOfRows == 2);
        assert(controller.table.tableColumns.firstObject.width > 400);
        NSTextView *editor = (NSTextView *)field.currentEditor;
        [controller control:field textView:editor doCommandBySelector:@selector(moveDown:)];
        SEL command = cancel ? @selector(cancelOperation:) : @selector(insertNewline:);
        [controller control:field textView:editor doCommandBySelector:command];
    });
    int value = qo_search("{\"placeholder\":\"搜索\",\"rows\":[\"A\",\"项目一\",\"项目二\"]}");
    assert(value == (cancel ? -1 : 2));
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        checkSearch(NO);
        checkSearch(YES);
    }
}
