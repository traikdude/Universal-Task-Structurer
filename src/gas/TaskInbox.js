/**
 * 📥 Task Inbox — turns 🆕 New rows in the "Task Inbox" Google Sheet into
 * real Google Tasks, so other tools (like Claude) can hand tasks to this
 * project by adding a sheet row instead of using the web page.
 *
 * Added 2026-12-04. Reuses the Tasks Advanced Service already enabled in
 * appsscript.json. Needs the spreadsheets scope to read the sheet.
 *
 * Sheet columns (📥 Inbox tab, row 1 = headers):
 *   A ✨ Status  B 📌 Task title  C 📅 Due date  D 📁 List  E 📝 Notes
 *   F 🆔 Task ID  G 🕐 Sent at    H 💬 Message
 *
 * One-time setup: run installTaskInboxTrigger() from the editor. It asks
 * for permission once and sets a 15-minute timer for processTaskInbox().
 */

var TASK_INBOX_SHEET_ID = '1sHgdVfbiBDvYNVa4-tj9nSGztFO_DjrPyoeWD2RxnGI';
var TASK_INBOX_TAB = '📥 Inbox';
var TASK_INBOX_MAX_PER_RUN = 25;
var TASK_INBOX_MINUTES = 15;
var TASK_INBOX_STATUS = { NEW: '🆕 New', SENT: '✅ Sent', ERROR: '❌ Error' };

// ─────────────────────────────────────────────
// 📥 Main worker (the timer runs this)
// ─────────────────────────────────────────────

/**
 * Sends every 🆕 New row to Google Tasks, then marks it ✅ Sent with the
 * task ID, or ❌ Error with the reason. Safe to run by hand any time.
 * @returns {{sent: number, errors: number, skipped?: boolean}}
 */
function processTaskInbox() {
  console.log('📥 [processTaskInbox] ENTRY');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    console.log('⏳ [processTaskInbox] Another run is busy — skipping this one');
    return { sent: 0, errors: 0, skipped: true };
  }

  var sent = 0;
  var errors = 0;
  try {
    var ss = SpreadsheetApp.openById(TASK_INBOX_SHEET_ID);
    var sheet = ss.getSheetByName(TASK_INBOX_TAB);
    if (!sheet) throw new Error('Tab "' + TASK_INBOX_TAB + '" not found in the Task Inbox sheet');

    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      console.log('✅ [processTaskInbox] EXIT — inbox is empty');
      return { sent: 0, errors: 0 };
    }

    var tz = ss.getSpreadsheetTimeZone();
    var rows = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
    var lists = null; // fetched only when there is work to do

    for (var i = 0; i < rows.length; i++) {
      if (sent + errors >= TASK_INBOX_MAX_PER_RUN) break;

      var status = String(rows[i][0]).trim();
      if (status.indexOf('New') === -1) continue;

      var rowNum = i + 2;
      try {
        var title = String(rows[i][1]).trim();
        if (!title) throw new Error('📌 Task title is empty');

        if (!lists) lists = taskInboxLists_();
        var target = taskInboxPickList_(lists, rows[i][3]);

        var payload = { title: title.substring(0, 1024) };
        var notes = String(rows[i][4] || '').trim();
        if (notes) payload.notes = notes.substring(0, 8192);
        var due = taskInboxDue_(rows[i][2], tz);
        if (due) payload.due = due;

        var created = Tasks.Tasks.insert(payload, target.id);

        sheet.getRange(rowNum, 1).setValue(TASK_INBOX_STATUS.SENT);
        sheet.getRange(rowNum, 6, 1, 3).setValues([[created.id, new Date(), target.note]]);
        SpreadsheetApp.flush();
        sent++;
        console.log('🎉 [processTaskInbox] Row ' + rowNum + ' sent to "' + target.title + '"');
      } catch (rowErr) {
        sheet.getRange(rowNum, 1).setValue(TASK_INBOX_STATUS.ERROR);
        sheet.getRange(rowNum, 8).setValue('❌ ' + rowErr.message);
        SpreadsheetApp.flush();
        errors++;
        console.error('🚨 [processTaskInbox] Row ' + rowNum + ' failed:', rowErr.message);
      }
    }

    console.log('✅ [processTaskInbox] EXIT — sent:', sent, 'errors:', errors);
    return { sent: sent, errors: errors };
  } finally {
    lock.releaseLock();
  }
}

// ─────────────────────────────────────────────
// ⏰ One-time timer setup
// ─────────────────────────────────────────────

/**
 * Creates the 15-minute timer for processTaskInbox (only once).
 * Run this from the editor; the first run shows Google's permission screen.
 */
function installTaskInboxTrigger() {
  console.log('⏰ [installTaskInboxTrigger] ENTRY');
  SpreadsheetApp.openById(TASK_INBOX_SHEET_ID); // makes sure sheet access is granted
  var existing = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'processTaskInbox';
  });
  if (existing.length > 0) {
    console.log('✅ [installTaskInboxTrigger] Timer already exists — nothing to do');
    return 'Timer already set';
  }
  ScriptApp.newTrigger('processTaskInbox').timeBased().everyMinutes(TASK_INBOX_MINUTES).create();
  console.log('🎉 [installTaskInboxTrigger] Timer set: every ' + TASK_INBOX_MINUTES + ' minutes');
  return 'Timer set';
}

// ─────────────────────────────────────────────
// 🧩 Private helpers (the trailing _ hides them from the web page)
// ─────────────────────────────────────────────

/** Loads the user's task lists once per run, plus the default list. */
function taskInboxLists_() {
  var res = Tasks.Tasklists.list({ maxResults: 100 });
  var items = (res && res.items) || [];
  var def = Tasks.Tasklists.get('@default');
  return { items: items, defaultId: def.id, defaultTitle: def.title };
}

/** Matches the 📁 List cell to a real list by name; blank or unknown uses the default. */
function taskInboxPickList_(lists, cell) {
  var wanted = String(cell || '').trim();
  if (!wanted) {
    return { id: lists.defaultId, title: lists.defaultTitle, note: 'Added to ' + lists.defaultTitle };
  }
  var lower = wanted.toLowerCase();
  for (var i = 0; i < lists.items.length; i++) {
    if (String(lists.items[i].title).trim().toLowerCase() === lower) {
      return { id: lists.items[i].id, title: lists.items[i].title, note: 'Added to ' + lists.items[i].title };
    }
  }
  return {
    id: lists.defaultId,
    title: lists.defaultTitle,
    note: '⚠️ No list named "' + wanted + '", added to ' + lists.defaultTitle
  };
}

/**
 * Turns the 📅 Due date cell into the date-only value Google Tasks wants.
 * Accepts a real date cell or text like 2026-12-05. Times are ignored by Google Tasks.
 */
function taskInboxDue_(cell, tz) {
  if (cell === '' || cell === null || cell === undefined) return null;
  var ymd;
  if (Object.prototype.toString.call(cell) === '[object Date]') {
    if (isNaN(cell.getTime())) throw new Error('📅 Due date is not a real date');
    ymd = Utilities.formatDate(cell, tz, 'yyyy-MM-dd');
  } else {
    var text = String(cell).trim();
    var m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) {
      ymd = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    } else {
      var parsed = new Date(text);
      if (isNaN(parsed.getTime())) throw new Error('📅 Due date "' + text + '" not understood (use 2026-12-05)');
      ymd = Utilities.formatDate(parsed, tz, 'yyyy-MM-dd');
    }
  }
  return ymd + 'T00:00:00.000Z';
}
