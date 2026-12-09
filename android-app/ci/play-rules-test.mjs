// node android-app/ci/play-rules-test.mjs [MainActivity.java] — the Google Play build's native rules (consumption-only):
// Razorpay hosts blocked, upi:/UPI-app schemes refused, our /software /download* /dl/* pages and installer files refused
// (links, intent: links, deep links, offline retry), src=play on every incoming URL on our host. Takes the helpers out of
// MainActivity.java and runs them with plain Java (single-file launch; no Android SDK — withPlaySrc runs against a small
// java.net.URI stand-in for android.net.Uri), and checks in the source that every Play rule is used only when
// IS_PLAY_BUILD and sits in the right place, so the direct (website) APK keeps its behaviour. Needs: java 11+.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const HERE = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const MA = process.argv[2] || process.env.MAIN_ACTIVITY || path.join(HERE, '../app/src/main/java/tech/aerogyan/app/MainActivity.java');
const src = fs.readFileSync(MA, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? '✅ ' : '❌ ') + m + (c || x === undefined ? '' : '\n   ' + JSON.stringify(x))); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const grabSig = (sig) => (src.match(new RegExp('    ' + esc(sig) + '\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}\\n')) || [])[0];
/** the text of the { … } block that opens at the first "{" at/after index i (start, end are indexes into src) */
const blockAt = (i) => {
  const s = src.indexOf('{', i); if (s < 0) return null;
  let d = 0;
  for (let k = s; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return { start: s, end: k, text: src.slice(s, k + 1) }; }
  return null;
};
const blockOf = (marker, from = 0) => { const i = src.indexOf(marker, from); return i < 0 ? null : { at: i, ...blockAt(i) }; };

const STATIC = [['String', 'playQuery'], ['boolean', 'ownHost'], ['boolean', 'isPaymentHost'], ['boolean', 'isAppPackage'],
  ['boolean', 'playBlocked'], ['boolean', 'isPayScheme'], ['String', 'trimDots']];
const helpers = STATIC.map(([t, n]) => grabSig('static ' + t + ' ' + n));
ok(helpers.every(Boolean), 'MainActivity has ' + STATIC.map((x) => x[1]).join(', '));
const wps = grabSig('String withPlaySrc'), own = grabSig('private boolean isOwnHost'), hof = grabSig('private static String hostOf');
ok(wps && own && hof, 'MainActivity has withPlaySrc, isOwnHost, hostOf');

// ---- wiring (source) ----
ok(/private static final boolean IS_PLAY_BUILD = "play"\.equals\(BuildConfig\.STORE\);/.test(src), 'IS_PLAY_BUILD comes from BuildConfig.STORE');
ok(/\+ \(IS_PLAY_BUILD \? " Store\/Play" : ""\)\);/.test(src), 'user agent gets " Store/Play" in the Play build only');
ok(/if \(!IS_PLAY_BUILD\) maybeCheckForUpdate\(\);/.test(src), 'no self-update in the Play build');
ok(/homeUrl = withPlaySrc\(BuildConfig\.START_URL\);/.test(src), 'the launch page gets src=play');

// onNewIntent: the only load sits inside the incomingAllowed branch, and the Play block comes before it
{
  const m = blockOf('protected void onNewIntent(Intent intent)');
  const b = m && blockOf('if (data != null && incomingAllowed(data.getScheme(), hostOf(data), appHost))', m.start);
  const inB = b && b.end < m.end;
  const blk = inB ? b.text : '';
  const iBlk = blk.indexOf('if (IS_PLAY_BUILD && isPlayBlocked(data))'), iLoad = blk.indexOf('web.loadUrl(withPlaySrc(data.toString()));');
  const loadsInM = m ? (m.text.match(/loadUrl\(/g) || []).length : 0;
  ok(inB && iLoad > 0 && loadsInM === 1, 'onNewIntent: the one loadUrl is inside the incomingAllowed (https + own host) branch', m && m.text);
  const pb = iBlk >= 0 ? blockAt(b.start + iBlk) : null;
  ok(iBlk >= 0 && iBlk < iLoad && pb && /toast\(PLAY_NOT_HERE\);\s*return;/.test(pb.text), 'onNewIntent: a Play-blocked deep link → toast + return, before the load', blk);
}
// startUrl: Play block → homeUrl, inside the incomingAllowed branch, before src=play
{
  const m = blockOf('private String startUrl(Intent intent)');
  const b = m && blockOf('if (data != null && incomingAllowed(data.getScheme(), hostOf(data), appHost))', m.start);
  const blk = b && b.end < m.end ? b.text : '';
  const iBlk = blk.indexOf('if (IS_PLAY_BUILD && isPlayBlocked(data)) return homeUrl;'), iRet = blk.indexOf('return withPlaySrc(data.toString());');
  ok(iBlk > 0 && iRet > iBlk, 'startUrl: deep link checked (https + own host), a Play-blocked one opens homeUrl, else src=play', m && m.text);
  ok(m && /\n        return homeUrl;\n    \}/.test(m.text), 'startUrl: no deep link → homeUrl');
}
ok(/if \(!IS_PLAY_BUILD \|\| url == null\) return url;/.test(src) && /!isOwnHost\(hostOf\(u\)\)\) return url;/.test(src), 'withPlaySrc: Play build only, our host only');
ok(/shouldInterceptRequest\(WebView view, WebResourceRequest request\) \{\s*if \(IS_PLAY_BUILD && isPaymentHost\(hostOf\(request\.getUrl\(\)\)\)\) return forbidden\(\);\s*return super\.shouldInterceptRequest\(view, request\);/.test(src)
  && /new WebResourceResponse\("text\/plain", "utf-8", 403, "Forbidden"/.test(src), 'Razorpay requests → 403 in the Play build, otherwise the default (direct unchanged)');
{
  const sw = blockOf('if (IS_PLAY_BUILD) {      // Play: a service worker');
  ok(sw && /ServiceWorkerController\.getInstance\(\)\.setServiceWorkerClient\(/.test(sw.text) && /return isPaymentHost\(hostOf\(request\.getUrl\(\)\)\) \? forbidden\(\) : null;/.test(sw.text)
    && src.indexOf('ServiceWorkerController.getInstance()') === src.lastIndexOf('ServiceWorkerController.getInstance()'), 'service-worker requests to Razorpay → 403 (Play only)');
}
// handleNavigation: order of the checks
{
  const h = blockOf('private boolean handleNavigation(Uri uri, boolean fromPopup)');
  const t = h ? h.text : '';
  const iRetry = t.indexOf('"retry".equals(uri.getHost())'), iPlay = t.indexOf('if (IS_PLAY_BUILD && isPlayBlocked(uri))'), iWeb = t.indexOf('if (scheme.equals("http") || scheme.equals("https"))');
  ok(iRetry > 0 && iPlay > iRetry && iWeb > iPlay, 'navigation: the Play block comes before the own-host / external / in-app decisions', t.slice(0, 900));
  const r = h && blockOf('if (scheme.equals("aerogyan") && "retry".equals(uri.getHost()))', h.start);
  ok(r && /String again = lastFailedUrl != null \? lastFailedUrl : homeUrl;\s*if \(IS_PLAY_BUILD && isPlayBlocked\(Uri\.parse\(again\)\)\) again = homeUrl;\s*web\.loadUrl\(again\);/.test(r.text),
    'offline retry: a Play-blocked page reopens homeUrl (direct: lastFailedUrl or homeUrl as before)', r && r.text);
  const iIntent = t.indexOf('if (IS_PLAY_BUILD && intent.getData() != null)'), iStart = t.indexOf('startActivity(intent);');
  const ib = iIntent >= 0 ? blockAt(h.start + iIntent) : null;
  ok(iIntent > 0 && iStart > iIntent && ib && ib.end < h.start + iStart, 'intent: links → the Play check runs before startActivity');
  ok(ib && /if \(isPayScheme\(ds\) \|\| isPlayBlocked\(d\)\) \{\s*(?:\/\/[^\n]*)?\s*toast\(PLAY_NOT_HERE\);\s*return true;/.test(ib.text), 'intent: a UPI/payment-app scheme or a blocked page → toast, refused', ib && ib.text);
  ok(ib && /if \(ds\.equals\("http"\) \|\| ds\.equals\("https"\)\) \{[\s\S]*?if \(!handleNavigation\(d, fromPopup\)\) \(fromPopup && popup != null \? popup : web\)\.loadUrl\(d\.toString\(\)\);\s*return true;/.test(ib.text),
    'intent: an http(s) target never goes to another app — it takes the in-app navigation checks', ib && ib.text);
}
ok(/if \(IS_PLAY_BUILD && isPlayBlocked\(Uri\.parse\(fallback\)\)\) \{/.test(src), 'an intent\'s browser_fallback_url to a blocked page refused (Play only)');
ok(/if \(IS_PLAY_BUILD && isAppPackage\(name, mimeType\)\) \{/.test(src), 'download listener refuses installers (Play only)');
ok(/if \(IS_PLAY_BUILD && isAppPackage\(name, mime\)\) return "denied";/.test(src), 'JS download bridge refuses installers (Play only)');
ok(hof && /if \(IS_PLAY_BUILD\) return trimDots\(h\);\s*(?:\/\/[^\n]*)?\s*return h == null \? "" : h\.toLowerCase\(Locale\.ROOT\);/.test(hof), 'hostOf trims trailing dots in the Play build only (direct as before)', hof);
// every use of a Play rule is behind IS_PLAY_BUILD: on the same line, inside an `if (IS_PLAY_BUILD…) {` block, or inside another Play rule
{
  const ranges = [];
  for (const m of src.matchAll(/if \(IS_PLAY_BUILD[^\n]*\{\s*(?:\/\/[^\n]*)?\n/g)) { const b = blockAt(m.index); if (b) ranges.push([b.start, b.end]); }
  for (const n of ['static boolean playBlocked', 'static boolean isPaymentHost', 'private boolean isPlayBlocked', 'String withPlaySrc', 'private static String hostOf']) {
    const i = src.indexOf('    ' + n); if (i >= 0) { const b = blockAt(i); ranges.push([b.start, b.end]); }
  }
  const bad = [];
  for (const m of src.matchAll(/\b(isPlayBlocked|isPaymentHost|isAppPackage|playBlocked|isPayScheme|trimDots|forbidden)\(/g)) {
    const ls = src.lastIndexOf('\n', m.index) + 1, line = src.slice(ls, src.indexOf('\n', m.index));
    if (/^\s*(static|private)[^=]*\b(isPlayBlocked|isPaymentHost|isAppPackage|playBlocked|isPayScheme|trimDots|forbidden)\(/.test(line)) continue; // definition
    if (line.includes('IS_PLAY_BUILD') || ranges.some(([a, b]) => m.index > a && m.index < b)) continue;
    bad.push(line.trim());
  }
  ok(bad.length === 0, 'every use of a Play rule is guarded by IS_PLAY_BUILD', bad);
}
ok(/static boolean incomingAllowed\(String scheme, String host, String appHost\) \{\s*return "https"\.equalsIgnoreCase\(scheme\) && ownHost\(host, appHost\);/.test(src)
  && /static boolean webScheme\(String scheme\)/.test(src), 'security fix intact: incomingAllowed + webScheme');

// ---- plain Java ----
const q = (v) => (v === null ? 'null' : JSON.stringify(v));
const runJava = (name, body) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR_SSD || os.tmpdir(), 'playrules-'));
  fs.writeFileSync(path.join(dir, name + '.java'), body);
  try { return execFileSync('java', [path.join(dir, name + '.java')], { encoding: 'utf8' }).trim().split('\n'); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
if (helpers.every(Boolean)) {
  const H = 'aerogyan.tech';
  const pq = [[null, 'src=play'], ['', 'src=play'], ['a=1', 'a=1&src=play'], ['src=web', 'src=play'], ['a=1&src=x&b=%20', 'a=1&b=%20&src=play'],
    ['src=play', 'src=play'], ['src', 'src=play'], ['srcx=1', 'srcx=1&src=play'], ['a=1&&b=2', 'a=1&b=2&src=play']];
  const pay = [['razorpay.com', true], ['checkout.razorpay.com', true], ['api.razorpay.com', true], ['CDN.Razorpay.com', true], ['rzp.io', true],
    ['x.rzp.io', true], ['razorpay.me', true], ['pages.razorpay.me', true], ['checkout.razorpay.com.', true], ['rzp.io..', true],
    ['razorpay.com.evil.com', false], ['notrazorpay.com', false], ['aerogyan.tech', false], ['', false], ['.', false], [null, false]];
  const pkg = [['AeroGyan-1.0.21.apk', null, true], ['x.APK', null, true], ['a.aab', null, true], ['a.xapk', null, true], ['a.apks', null, true],
    ['Setup.exe', null, true], ['a.msi', null, true], ['a.dmg', null, true], ['a.pkg', null, true], ['a.AppImage', null, true], ['a.deb', null, true],
    ['download', 'application/vnd.android.package-archive', true], ['notes.pdf', 'application/pdf', false], ['notes.pdf', null, false],
    ['apk-guide.pdf', null, false], [null, null, false], ['', '', false]];
  const ps = [['upi', true], ['UPI', true], ['tez', true], ['gpay', true], ['phonepe', true], ['paytmmp', true], ['paytm', true], ['credpay', true],
    ['bhim', true], ['mobikwik', true], ['googlepay', true], ['https', false], ['http', false], ['intent', false], ['mailto', false], ['tel', false],
    ['whatsapp', false], ['market', false], ['aerogyan', false], ['javascript', false], ['about', false], ['blob', false], ['data', false], [null, false]];
  const td = [['checkout.razorpay.com.', 'checkout.razorpay.com'], ['a..', 'a'], ['AeroGyan.Tech.', 'aerogyan.tech'], ['aerogyan.tech', 'aerogyan.tech'], ['.', ''], ['', ''], [null, '']];
  const blk = [
    ['upi', null, null, true], ['UPI', 'pay', null, true], ['tez', 'upi', '/pay', true], ['gpay', 'upi', '/pay', true], ['phonepe', 'pay', null, true],
    ['paytmmp', 'pay', null, true], ['credpay', 'upi', '/pay', true],
    ['https', 'checkout.razorpay.com', '/v1/checkout.js', true], ['https', 'rzp.io', '/l/abc', true], ['https', 'checkout.razorpay.com.', '/v1/checkout.js', true],
    ['https', 'aerogyan.tech', '/software', true], ['https', 'aerogyan.tech', '/software/', true], ['https', 'aerogyan.tech', '/Software/win', true],
    ['https', 'aerogyan.tech', '/download', true], ['https', 'aerogyan.tech', '/downloads', true], ['https', 'aerogyan.tech', '/download/aerogyan', true],
    ['https', 'aerogyan.tech', '/download/office/pack/x.zip', true],
    ['https', 'aerogyan.tech', '/dl/aerogyan.apk', true], ['https', 'aerogyan.tech', '/dl/x', true], ['https', 'ganak.aerogyan.tech', '/download', true],
    ['https', 'aerogyan.tech.', '/software', true], ['http', 'aerogyan.tech..', '/download', true],
    ['http', 'aerogyan.tech', '/software', true], ['https', 'aerogyan.tech', '/files/app.apk', true], ['https', 'github.com', '/x/releases/a.apk', true],
    ['https', 'example.com', '/Setup.exe', true],
    ['intent', 'checkout.razorpay.com', '/v1/checkout', true], ['intent', 'aerogyan.tech', '/software', true], ['intent', 'example.com', '/a.apk', true],
    ['https', 'aerogyan.tech', '/', false], ['https', 'aerogyan.tech', '', false], ['https', 'aerogyan.tech', null, false],
    ['https', 'aerogyan.tech', '/app', false], ['https', 'aerogyan.tech', '/softwares-course', false], ['https', 'aerogyan.tech', '/course/software', false],
    ['https', 'aerogyan.tech', '/dlx', false], ['https', 'aerogyan.tech', '/api/download-notes', false],
    ['https', 'example.com', '/software', false], ['https', 'example.com', '/download', false], ['https', 'youtube.com', '/watch', false],
    ['mailto', null, null, false], ['tel', null, null, false], ['javascript', null, null, false], [null, null, null, false]];
  // these pass playBlocked and are decided after Intent.parseUri (payment scheme / blocked data → refused, http(s) data → in-app checks)
  const blkIntent = [['intent', null, null, false], ['intent', 'pay', null, false], ['intent', 'aerogyan.tech', '/app', false]];
  const java = `import java.util.Locale;\npublic class PlayRules {\n${helpers.join('\n')}\n  public static void main(String[] a) {\n`
    + pq.map(([i]) => `    System.out.println(playQuery(${q(i)}));`).join('\n') + '\n'
    + pay.map(([h]) => `    System.out.println(isPaymentHost(${q(h)}));`).join('\n') + '\n'
    + pkg.map(([n, m]) => `    System.out.println(isAppPackage(${q(n)}, ${q(m)}));`).join('\n') + '\n'
    + ps.map(([s]) => `    System.out.println(isPayScheme(${q(s)}));`).join('\n') + '\n'
    + td.map(([h]) => `    System.out.println("[" + trimDots(${q(h)}) + "]");`).join('\n') + '\n'
    + [...blk, ...blkIntent].map(([s, h, p]) => `    System.out.println(playBlocked(${q(s)}, ${q(h)}, ${q(p)}, "${H}"));`).join('\n') + '\n  }\n}\n';
  const out = runJava('PlayRules', java);
  let k = 0;
  pq.forEach(([i, want]) => { const o = out[k++]; ok(o === want, `playQuery(${q(i)}) = ${want}`, o); });
  pay.forEach(([h, want]) => { const o = out[k++]; ok(o === String(want), `payment host ${q(h)} → ${want ? 'blocked' : 'allowed'}`, o); });
  pkg.forEach(([n, m, want]) => { const o = out[k++]; ok(o === String(want), `installer ${q(n)} ${m || ''} → ${want}`, o); });
  ps.forEach(([s, want]) => { const o = out[k++]; ok(o === String(want), `pay scheme ${q(s)} → ${want ? 'refused' : 'not a payment'}`, o); });
  td.forEach(([h, want]) => { const o = out[k++]; ok(o === `[${want}]`, `trimDots(${q(h)}) = "${want}"`, o); });
  blk.forEach(([s, h, p, want]) => { const o = out[k++]; ok(o === String(want), `Play link ${s}://${h || ''}${p || ''} → ${want ? 'refused' : 'opens'}`, o); });
  blkIntent.forEach(([s, h, p, want]) => { const o = out[k++]; ok(o === String(want), `Play link ${s}://${h || ''}${p || ''} → not refused by URL, goes to the parsed-intent check`, o); });
}

// ---- withPlaySrc, run for real (the Play build and the direct build) against a java.net.URI stand-in for android.net.Uri ----
if (wps && own && hof && helpers.every(Boolean)) {
  const URI_STUB = `
  static class Uri {
    final java.net.URI u; final String raw;
    Uri(String raw) { this.raw = raw; java.net.URI x = null; try { x = new java.net.URI(raw); } catch (Exception e) { } u = x; }
    static Uri parse(String s) { return new Uri(s); }
    boolean isHierarchical() { return u != null && !u.isOpaque(); }
    String getHost() { return u == null ? null : u.getHost(); }
    String getEncodedQuery() { return u == null ? null : u.getRawQuery(); }
    Builder buildUpon() { return new Builder(this); }
    public String toString() { return raw; }
    static class Builder {
      final Uri b; String q;
      Builder(Uri b) { this.b = b; }
      Builder encodedQuery(String q) { this.q = q; return this; }
      Uri build() { java.net.URI x = b.u; return new Uri(x.getScheme() + "://" + x.getRawAuthority() + (x.getRawPath() == null ? "" : x.getRawPath())
          + (q == null ? "" : "?" + q) + (x.getRawFragment() == null ? "" : "#" + x.getRawFragment())); }
    }
  }`;
  const W = [
    ['https://aerogyan.tech/app', 'https://aerogyan.tech/app?src=play'],
    ['https://aerogyan.tech/app?x=1#frag', 'https://aerogyan.tech/app?x=1&src=play#frag'],
    ['https://aerogyan.tech/c/1?src=web&a=%20b#t=3', 'https://aerogyan.tech/c/1?a=%20b&src=play#t=3'],
    ['https://aerogyan.tech/app?src=play', 'https://aerogyan.tech/app?src=play'],
    ['https://ganak.aerogyan.tech/', 'https://ganak.aerogyan.tech/?src=play'],
    ['https://aerogyan.tech./app', 'https://aerogyan.tech./app?src=play'],
    ['https://example.com/a?x=1', 'https://example.com/a?x=1'],
    ['https://aerogyan.tech.evil.com/', 'https://aerogyan.tech.evil.com/'],
    ['mailto:help@aerogyan.tech', 'mailto:help@aerogyan.tech'],
    [null, null]];
  const cls = (name, play) => `import java.util.Locale;\npublic class ${name} {\n  static final boolean IS_PLAY_BUILD = ${play};\n  String appHost = "aerogyan.tech";\n${URI_STUB}\n`
    + `${helpers[1]}\n${helpers[6]}\n${own}\n${hof}\n${helpers[0]}\n${wps}\n  public static void main(String[] a) {\n    ${name} m = new ${name}();\n`
    + W.map(([i]) => `    System.out.println(String.valueOf(m.withPlaySrc(${q(i)})));`).join('\n') + '\n  }\n}\n';
  const po = runJava('WpsPlay', cls('WpsPlay', true)), dout = runJava('WpsDirect', cls('WpsDirect', false));
  W.forEach(([i, want], k) => ok(po[k] === String(want), `play withPlaySrc(${q(i)}) = ${want}`, po[k]));
  W.forEach(([i], k) => ok(dout[k] === String(i), `direct withPlaySrc(${q(i)}) unchanged`, dout[k]));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
