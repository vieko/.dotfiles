// approvals-alert.js -- the macOS approval alert (JXA). `approvals prompt` runs it:
//   APPROVAL_JSON='{...}' osascript -l JavaScript approvals-alert.js
// and reads "approve" or "deny" from stdout. Expiry or an answer elsewhere
// kills the process, which records nothing.
//
// Input: { headline, subline, action, risk: "low"|"high", facts: [[label, value]],
//          why?, command?, footer?, beep? }  (summary from destructive-guard/context.mjs)
//
// Layout follows Vercel's interface guidelines: a bold headline that reads
// alone, a specific Title Case button ("Push 64 Commits"), gray labels in a
// fixed column, values in the body color, the command last in monospace.
//
// No key answers it: both buttons drop their key equivalents and refuse
// focus, so typed text, Return, Escape, Space and Tab then Space press
// nothing; only a click does (hand-tested 2026-12-21). It does not take
// focus from the window you type in; it floats above other windows instead.

ObjC.import("Foundation");
ObjC.import("AppKit");

function run() {
	const env = $.NSProcessInfo.processInfo.environment;
	const data = JSON.parse(ObjC.unwrap(env.objectForKey("APPROVAL_JSON")) || "{}");
	const app = $.NSApplication.sharedApplication;
	app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
	if (data.beep) $.NSBeep();

	const alert = $.NSAlert.alloc.init;
	alert.messageText = data.headline || "Approve this step?";
	alert.informativeText = data.subline || "";
	const high = data.risk === "high";
	const symbol = high ? "exclamationmark.triangle.fill" : "arrow.up.circle.fill";
	const img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symbol, high ? "High risk" : "Approval");
	if (img && !img.isNil()) {
		const sized = img.imageWithSymbolConfiguration($.NSImageSymbolConfiguration.configurationWithPointSizeWeight(44, $.NSFontWeightRegular));
		const tint = high ? $.NSColor.systemRedColor : $.NSColor.controlAccentColor;
		alert.icon = sized.imageWithSymbolConfiguration($.NSImageSymbolConfiguration.configurationWithHierarchicalColor(tint));
	}

	const deny = alert.addButtonWithTitle("Deny");
	const yes = alert.addButtonWithTitle(data.action || "Approve");
	if (high) yes.hasDestructiveAction = true;
	for (const b of [deny, yes]) {
		b.keyEquivalent = "";
		b.refusesFirstResponder = true;
	}

	const W = 440;
	const COL = 76;
	const text = $.NSMutableAttributedString.alloc.init;
	// NSAttributedString's init methods are missing from the JXA bridge; append and style ranges.
	const add = (s, attrs) => {
		const start = text.length;
		text.mutableString.appendString(s);
		text.addAttributesRange(attrs, $.NSMakeRange(start, text.length - start));
	};
	const attrs = (font, color, para) =>
		$.NSDictionary.dictionaryWithObjectsForKeys($([font, color, para]), $([$.NSFontAttributeName, $.NSForegroundColorAttributeName, $.NSParagraphStyleAttributeName]));
	const grid = $.NSMutableParagraphStyle.alloc.init;
	grid.tabStops = $.NSArray.arrayWithObject($.NSTextTab.alloc.initWithTextAlignmentLocationOptions($.NSTextAlignmentLeft, COL, $()));
	grid.headIndent = COL;
	grid.paragraphSpacing = 3;
	const label = $.NSFont.systemFontOfSizeWeight(12, $.NSFontWeightMedium);
	const body = $.NSFont.systemFontOfSize(12);
	const gray = $.NSColor.secondaryLabelColor;
	const ink = $.NSColor.labelColor;

	for (const [k, v] of data.facts || []) {
		add(`${k}\t`, attrs(label, gray, grid));
		add(`${v}\n`, attrs(body, ink, grid));
	}
	if (data.why) {
		const gap = $.NSMutableParagraphStyle.alloc.init;
		gap.setParagraphStyle(grid);
		gap.paragraphSpacingBefore = 6;
		add("Why\t", attrs(label, gray, gap));
		add(`${data.why}\n`, attrs(body, ink, gap));
	}
	const mono = $.NSFont.monospacedSystemFontOfSizeWeight(11, $.NSFontWeightRegular);
	if (data.command) {
		const code = $.NSMutableParagraphStyle.alloc.init;
		code.paragraphSpacingBefore = 8;
		add(`${data.command}\n`, attrs(mono, gray, code));
	}
	if (data.footer) {
		const foot = $.NSMutableParagraphStyle.alloc.init;
		foot.paragraphSpacingBefore = 4;
		add(data.footer, attrs($.NSFont.systemFontOfSize(11), $.NSColor.tertiaryLabelColor, foot));
	}

	const field = $.NSTextField.labelWithAttributedString(text);
	field.preferredMaxLayoutWidth = W;
	field.selectable = true;
	field.refusesFirstResponder = true;
	const size = field.sizeThatFits($.NSMakeSize(W, 10000));
	field.frame = $.NSMakeRect(0, 0, W, size.height);
	alert.accessoryView = field;

	alert.window.level = $.NSFloatingWindowLevel;
	const r = alert.runModal;
	return r === $.NSAlertSecondButtonReturn ? "approve" : r === $.NSAlertFirstButtonReturn ? "deny" : "";
}
