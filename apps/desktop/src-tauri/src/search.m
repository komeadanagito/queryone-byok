//! Presents a keyboard-driven AppKit workspace search and returns the original row index.
#import <AppKit/AppKit.h>

@interface QOSearch : NSObject <NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSArray<NSString *> *rows;
@property(nonatomic, strong) NSMutableArray<NSNumber *> *matches;
@property(nonatomic, strong) NSTableView *table;
@property(nonatomic) int result;
@end

@implementation QOSearch
- (NSInteger)numberOfRowsInTableView:(NSTableView *)table { return self.matches.count; }
- (NSView *)tableView:(NSTableView *)table viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    NSTextField *label = [table makeViewWithIdentifier:@"result" owner:nil];
    if (!label) {
        label = [NSTextField labelWithString:@""];
        label.identifier = @"result";
        label.lineBreakMode = NSLineBreakByTruncatingMiddle;
    }
    label.stringValue = self.rows[self.matches[row].unsignedIntegerValue];
    return label;
}
- (void)filter:(NSString *)text {
    NSString *query = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    self.matches = [NSMutableArray array];
    for (NSUInteger i = 0; i < self.rows.count; ++i) {
        if (!query.length || [self.rows[i] localizedCaseInsensitiveContainsString:query])
            [self.matches addObject:@(i)];
    }
    [self.table reloadData];
    if (self.matches.count) [self select:0];
}
- (void)select:(NSInteger)row {
    NSInteger count = self.matches.count;
    if (!count) return;
    row = (row + count) % count;
    [self.table selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
    [self.table scrollRowToVisible:row];
}
- (void)controlTextDidChange:(NSNotification *)note { [self filter:[note.object stringValue]]; }
- (void)choose:(id)sender {
    NSInteger row = self.table.selectedRow;
    if (row < 0 || row >= (NSInteger)self.matches.count) return;
    self.result = self.matches[row].intValue;
    [NSApp stopModal];
}
- (BOOL)control:(NSControl *)control textView:(NSTextView *)editor doCommandBySelector:(SEL)sel {
    if (editor.hasMarkedText) return NO;
    if (sel == @selector(moveDown:)) [self select:self.table.selectedRow + 1];
    else if (sel == @selector(moveUp:)) [self select:self.table.selectedRow - 1];
    else if (sel == @selector(insertNewline:)) [self choose:nil];
    else if (sel == @selector(cancelOperation:)) [NSApp stopModal];
    else return NO;
    return YES;
}
- (void)windowWillClose:(NSNotification *)note { [NSApp stopModal]; }
@end

int qo_search(const char *json) {
    if (NSApp.modalWindow) return -2;
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    QOSearch *controller = [QOSearch new];
    controller.rows = request[@"rows"];
    controller.result = -1;
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0,0,560,392)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    panel.title = request[@"placeholder"];
    panel.delegate = controller;
    NSSearchField *search = [[NSSearchField alloc] initWithFrame:NSMakeRect(12,350,536,28)];
    search.placeholderString = panel.title;
    search.delegate = controller;
    [panel.contentView addSubview:search];
    NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0,0,560,338)];
    scroll.hasVerticalScroller = YES;
    NSTableView *table = [[NSTableView alloc] initWithFrame:scroll.bounds];
    controller.table = table;
    [table addTableColumn:[[NSTableColumn alloc] initWithIdentifier:@"workspace"]];
    table.headerView = nil;
    table.rowHeight = 32;
    table.delegate = controller;
    table.dataSource = controller;
    table.target = controller;
    table.action = @selector(choose:);
    scroll.documentView = table;
    [table sizeLastColumnToFit];
    [panel.contentView addSubview:scroll];
    [controller filter:@""];
    [panel center];
    [panel makeFirstResponder:search];
    [NSApp runModalForWindow:panel];
    [panel orderOut:nil];
    return controller.result;
}
