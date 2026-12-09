// node android-app/ci/play-rules-test.mjs [MainActivity.java] — the Google Play build's native rules (consumption-only):
// Razorpay hosts blocked, upi: refused, our /software /download* /dl/* pages and installer files refused, src=play on
// every incoming URL on our host. Takes the static helpers out of MainActivity.java and runs them with plain Java
// (single-file launch; no Android SDK), and checks in the source that every Play rule is used only when IS_PLAY_BUILD,
// so the direct (website) APK keeps its behaviour. Needs: java 11+.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const HERE = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const MA = process.argv[2] || process.env.MAIN_ACTIVITY || path.join(HERE, '../app/src/main/java/tech/aerogyan/app/MainActivity.java');
const src = fs.readFileSync(MA, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? '✅ ' : '❌ ') + m + (c || x === undefined ? '' : '\n   ' + JSON.stringify(x))); };
const grab = (type, name) => (src.match(new RegExp('    static ' + type + ' ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}\\n')) || [])[0];
const helpers = [['String', 'playQuery'], ['boolean', 'ownHost'], ['boolean', 'isPaymentHost'], ['boolean', 'isAppPackage'], ['boolean', 'playBlocked']]
  .map(([t, n]) => grab(t, n));
ok(helpers.every(Boolean), 'MainActivity has playQuery, ownHost, isPaymentHost, isAppPackage, playBlocked');

// ---- wiring (source) ----
ok(/private static final boolean IS_PLAY_BUILD = "play"\.equals\(BuildConfig\.STORE\);/.test(src), 'IS_PLAY_BUILD comes from BuildConfig.STORE');
ok(/\+ \(IS_PLAY_BUILD \? " Store\/Play" : ""\)\);/.test(src), 'user agent gets " Store/Play" in the Play build only');
ok(/if \(!IS_PLAY_BUILD\) maybeCheckForUpdate\(\);/.test(src), 'no self-update in the Play build');
ok(/homeUrl = withPlaySrc\(BuildConfig\.START_URL\);/.test(src), 'the launch page gets src=play');
const sU = /private String startUrl\(Intent intent\) \{[\s\S]*?\n    \}/.exec(src);
ok(sU && /incomingAllowed\(data\.getScheme\(\), hostOf\(data\), appHost\)\) \{\s*return withPlaySrc\(data\.toString\(\)\);/.test(sU[0])
  && /return homeUrl;/.test(sU[0]), 'a deep link at start gets src=play (after the https/own-host check)', sU && sU[0]);
const nI = /protected void onNewIntent\(Intent intent\) \{[\s\S]*?\n    \}/.exec(src);
ok(nI && /incomingAllowed\(data\.getScheme\(\), hostOf\(data\), appHost\)/.test(nI[0]) && /web\.loadUrl\(withPlaySrc\(data\.toString\(\)\)\);/.test(nI[0]),
  'onNewIntent keeps the security check and adds src=play', nI && nI[0]);
ok(/if \(!IS_PLAY_BUILD \|\| url == null\) return url;/.test(src) && /!isOwnHost\(hostOf\(u\)\)\) return url;/.test(src), 'withPlaySrc: Play build only, our host only');
ok(/shouldInterceptRequest\(WebView view, WebResourceRequest request\) \{\s*if \(IS_PLAY_BUILD && isPaymentHost\(hostOf\(request\.getUrl\(\)\)\)\) \{\s*return new WebResourceResponse\("text\/plain", "utf-8", 403,/.test(src)
  && /return super\.shouldInterceptRequest\(view, request\);/.test(src), 'Razorpay requests → 403 in the Play build, otherwise the default (direct unchanged)');
ok(/if \(IS_PLAY_BUILD && isPlayBlocked\(uri\)\) \{/.test(src), 'navigation: blocked links refused (Play only)');
ok(/if \(IS_PLAY_BUILD && intent\.getData\(\) != null && "upi"\.equalsIgnoreCase\(intent\.getData\(\)\.getScheme\(\)\)\) \{/.test(src), 'intent://…#Intent;scheme=upi refused (Play only)');
ok(/if \(IS_PLAY_BUILD && isPlayBlocked\(Uri\.parse\(fallback\)\)\) \{/.test(src), 'an intent\'s browser_fallback_url to a blocked page refused (Play only)');
ok(/if \(IS_PLAY_BUILD && isAppPackage\(name, mimeType\)\) \{/.test(src), 'download listener refuses installers (Play only)');
ok(/if \(IS_PLAY_BUILD && isAppPackage\(name, mime\)\) return "denied";/.test(src), 'JS download bridge refuses installers (Play only)');
// every call of a Play rule outside its own definition is behind IS_PLAY_BUILD (or inside withPlaySrc/isPlayBlocked)
const calls = [...src.matchAll(/^.*\b(isPlayBlocked|isPaymentHost|isAppPackage|playBlocked)\(.*$/gm)].map((m) => m[0])
  .filter((l) => !/static boolean|private boolean isPlayBlocked|return playBlocked|if \(isPaymentHost\(host\)\)|if \(isAppPackage\(p, null\)\)/.test(l));
ok(calls.length > 0 && calls.every((l) => l.includes('IS_PLAY_BUILD')), 'every use of a Play rule is guarded by IS_PLAY_BUILD', calls);
ok(/static boolean incomingAllowed\(String scheme, String host, String appHost\) \{\s*return "https"\.equalsIgnoreCase\(scheme\) && ownHost\(host, appHost\);/.test(src)
  && /static boolean webScheme\(String scheme\)/.test(src), 'security fix intact: incomingAllowed + webScheme');

// ---- plain Java ----
if (helpers.every(Boolean)) {
  const H = 'aerogyan.tech';
  const q = (v) => (v === null ? 'null' : JSON.stringify(v));
  const pq = [[null, 'src=play'], ['', 'src=play'], ['a=1', 'a=1&src=play'], ['src=web', 'src=play'], ['a=1&src=x&b=%20', 'a=1&b=%20&src=play'],
    ['src=play', 'src=play'], ['src', 'src=play'], ['srcx=1', 'srcx=1&src=play'], ['a=1&&b=2', 'a=1&b=2&src=play']];
  const pay = [['razorpay.com', true], ['checkout.razorpay.com', true], ['api.razorpay.com', true], ['CDN.Razorpay.com', true], ['rzp.io', true],
    ['x.rzp.io', true], ['razorpay.me', true], ['pages.razorpay.me', true], ['razorpay.com.evil.com', false], ['notrazorpay.com', false],
    ['aerogyan.tech', false], ['', false], [null, false]];
  const pkg = [['AeroGyan-1.0.21.apk', null, true], ['x.APK', null, true], ['a.aab', null, true], ['a.xapk', null, true], ['a.apks', null, true],
    ['Setup.exe', null, true], ['a.msi', null, true], ['a.dmg', null, true], ['a.pkg', null, true], ['a.AppImage', null, true], ['a.deb', null, true],
    ['download', 'application/vnd.android.package-archive', true], ['notes.pdf', 'application/pdf', false], ['notes.pdf', null, false],
    ['apk-guide.pdf', null, false], [null, null, false], ['', '', false]];
  const blk = [
    ['upi', null, null, true], ['UPI', 'pay', null, true],
    ['https', 'checkout.razorpay.com', '/v1/checkout.js', true], ['https', 'rzp.io', '/l/abc', true],
    ['https', 'aerogyan.tech', '/software', true], ['https', 'aerogyan.tech', '/software/', true], ['https', 'aerogyan.tech', '/Software/win', true],
    ['https', 'aerogyan.tech', '/download', true], ['https', 'aerogyan.tech', '/downloads', true], ['https', 'aerogyan.tech', '/download/aerogyan', true],
    ['https', 'aerogyan.tech', '/dl/aerogyan.apk', true], ['https', 'aerogyan.tech', '/dl/x', true], ['https', 'ganak.aerogyan.tech', '/download', true],
    ['http', 'aerogyan.tech', '/software', true], ['https', 'aerogyan.tech', '/files/app.apk', true], ['https', 'github.com', '/x/releases/a.apk', true],
    ['https', 'example.com', '/Setup.exe', true],
    ['https', 'aerogyan.tech', '/', false], ['https', 'aerogyan.tech', '', false], ['https', 'aerogyan.tech', null, false],
    ['https', 'aerogyan.tech', '/app', false], ['https', 'aerogyan.tech', '/softwares-course', false], ['https', 'aerogyan.tech', '/course/software', false],
    ['https', 'aerogyan.tech', '/dlx', false], ['https', 'aerogyan.tech', '/api/download-notes', false],
    ['https', 'example.com', '/software', false], ['https', 'example.com', '/download', false], ['https', 'youtube.com', '/watch', false],
    ['mailto', null, null, false], ['tel', null, null, false], ['intent', null, null, false], ['javascript', null, null, false], [null, null, null, false]];
  const java = `import java.util.Locale;\npublic class PlayRules {\n${helpers.join('\n')}\n  public static void main(String[] a) {\n`
    + pq.map(([i]) => `    System.out.println(playQuery(${q(i)}));`).join('\n') + '\n'
    + pay.map(([h]) => `    System.out.println(isPaymentHost(${q(h)}));`).join('\n') + '\n'
    + pkg.map(([n, m]) => `    System.out.println(isAppPackage(${q(n)}, ${q(m)}));`).join('\n') + '\n'
    + blk.map(([s, h, p]) => `    System.out.println(playBlocked(${q(s)}, ${q(h)}, ${q(p)}, "${H}"));`).join('\n') + '\n  }\n}\n';
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR_SSD || os.tmpdir(), 'playrules-'));
  fs.writeFileSync(path.join(dir, 'PlayRules.java'), java);
  const out = execFileSync('java', [path.join(dir, 'PlayRules.java')], { encoding: 'utf8' }).trim().split('\n');
  let k = 0;
  pq.forEach(([i, want]) => { const o = out[k++]; ok(o === want, `playQuery(${q(i)}) = ${want}`, o); });
  pay.forEach(([h, want]) => { const o = out[k++]; ok(o === String(want), `payment host ${q(h)} → ${want ? 'blocked' : 'allowed'}`, o); });
  pkg.forEach(([n, m, want]) => { const o = out[k++]; ok(o === String(want), `installer ${q(n)} ${m || ''} → ${want}`, o); });
  blk.forEach(([s, h, p, want]) => { const o = out[k++]; ok(o === String(want), `Play link ${s}://${h || ''}${p || ''} → ${want ? 'refused' : 'opens'}`, o); });
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
