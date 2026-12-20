/* Train Chart Planner: Shared constants, DOM shortcut, text and time helpers.
   Time model: an "abs" time is minutes since 1970-01-01 00:00 IST. Timetable
   times are minutes after midnight of the train's origin date, so a run that
   leaves its origin on day `o` is at `o * 1440 + t` for any timetable time t. */
'use strict';

var LOCAL_KEY = 'trainChartPlanner.sightings';
var PREFS_KEY = 'trainChartPlanner.prefs';
var DAY = 1440;
var WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
var WDL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Median gap of logged mid-route charts (charting station is not the origin).
var MIDROUTE_GAP = 585; // 9h45m
var ORIGIN_GAP = 480;   // 8h rule

var $ = function (id) { return document.getElementById(id); };

// ---------- text & time helpers ----------
function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
// "NZM JBP SF EXP" -> "NZM JBP SF Exp"; "BHOPAL EXPRESS" -> "Bhopal Express". Short words are codes.
var WORDS = { EXP: 'Exp', SPL: 'Spl', EX: 'Ex', JN: 'Jn', 'JN.': 'Jn.', MAIL: 'Mail', CANTT: 'Cantt' };
function nice(name) {
  return String(name).toLowerCase().split(/(\s+|-|\(|\))/).map(function (w) {
    var up = w.toUpperCase();
    if (WORDS[up]) return WORDS[up];
    if (/^(of|the|and|ki|ka|se|new|old)$/.test(w)) return w.charAt(0).toUpperCase() + w.slice(1);
    if (/^[a-z]{1,3}\.?$/.test(w) || /^[^aeiou\W\d]{2,5}$/.test(w)) return up;   // short words and vowel-less words are codes
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join('');
}
function dayOf(iso) { var a = iso.split('-'); return Date.UTC(+a[0], a[1] - 1, +a[2]) / 864e5; }
function hm(str) { var a = str.split(':'); return (+a[0]) * 60 + (+a[1]); }
function absOf(dateIso, timeStr) { return dayOf(dateIso) * DAY + hm(timeStr || '00:00'); }
function parseDT(s) { var p = s.replace('T', ' ').split(' '); return absOf(p[0], p[1]); }
function weekday(day) { return (((day + 3) % 7) + 7) % 7; } // 0 = Mon
function pad(n) { return (n < 10 ? '0' : '') + n; }
function isoDay(day) { var d = new Date(day * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function ymd(day) { return isoDay(day).replace(/-/g, ''); }
function dayNo(abs) { return Math.floor(abs / DAY); }
function clock(abs) { var m = ((abs % DAY) + DAY) % DAY; return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
function dayLabel(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WD[weekday(day)] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
function longDay(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WDL[weekday(day)] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
function shortDay(abs) { var day = dayNo(abs), d = new Date(day * 864e5); return WD[weekday(day)] + ' ' + d.getUTCDate(); }
function dur(m) { var s = m < 0 ? '−' : ''; m = Math.abs(Math.round(m)); return s + Math.floor(m / 60) + 'h ' + pad(m % 60) + 'm'; }
function shortDur(m) { return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60 ? pad(m % 60) : ''); }
function nowAbs() { return Math.floor(Date.now() / 60000) + 330; } // IST = UTC+5:30
function rel(abs) {
  var d = abs - nowAbs(), a = Math.abs(d);
  if (a < 1) return 'now';
  var s = a < 60 ? a + 'm' : a < DAY ? Math.floor(a / 60) + 'h ' + pad(a % 60) + 'm' : Math.floor(a / DAY) + 'd ' + Math.floor(a % DAY / 60) + 'h';
  return d > 0 ? 'in ' + s : s + ' ago';
}
