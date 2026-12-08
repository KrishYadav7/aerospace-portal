// node android-intentscheme.mjs [MainActivity.java] — SECURITY 2026-12-09: a link from another app (onNewIntent / cold start)
// opens in the WebView only as https on our host. Takes the static helpers out of MainActivity.java and runs them with
// plain Java (single-file launch; no Android SDK). Needs: java 11+.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const HERE = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const MA = process.argv[2] || process.env.MAIN_ACTIVITY || path.join(HERE, '../app/src/main/java/tech/aerogyan/app/MainActivity.java');
const src = fs.readFileSync(MA, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? '✅ ' : '❌ ') + m + (c || x === undefined ? '' : '\n   ' + JSON.stringify(x))); };
const grab = (name) => (src.match(new RegExp('    static boolean ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}\\n')) || [])[0];
const helpers = ['incomingAllowed', 'ownHost', 'webScheme'].map(grab);
ok(helpers.every(Boolean), 'MainActivity has incomingAllowed, ownHost, webScheme');
const nI = /protected void onNewIntent\(Intent intent\) \{[\s\S]*?\n    \}/.exec(src);
ok(nI && /incomingAllowed\(data\.getScheme\(\), hostOf\(data\), appHost\)/.test(nI[0]) && !/isOwnHost\(hostOf\(data\)\)/.test(nI[0]), 'onNewIntent checks the scheme (https) and the host', nI && nI[0]);
const sU = /private String startUrl\(Intent intent\) \{[\s\S]*?\n    \}/.exec(src);
ok(sU && /incomingAllowed\(data\.getScheme\(\), hostOf\(data\), appHost\)/.test(sU[0]), 'the cold start (startUrl) uses the same check');
ok(/!TextUtils\.isEmpty\(fallback\) && webScheme\(Uri\.parse\(fallback\)\.getScheme\(\)\)/.test(src), 'an intent: link\'s browser_fallback_url loads only as http(s)');
if (helpers.every(Boolean)) {
  const H = 'aerogyan.tech';
  const cases = [
    ['https', 'aerogyan.tech', true], ['HTTPS', 'aerogyan.tech', true], ['https', 'medico.aerogyan.tech', true],
    ['javascript', 'aerogyan.tech', false], ['http', 'aerogyan.tech', false], ['intent', 'aerogyan.tech', false],
    ['file', 'aerogyan.tech', false], ['content', 'aerogyan.tech', false], ['data', 'aerogyan.tech', false],
    ['https', 'evil.com', false], ['https', 'aerogyan.tech.evil.com', false], ['https', 'evilaerogyan.tech', false],
    [null, 'aerogyan.tech', false], ['https', null, false], ['https', '', false]];
  const web = [['https', true], ['http', true], ['javascript', false], ['file', false], ['intent', false], [null, false]];
  const q = (v) => (v === null ? 'null' : JSON.stringify(v));
  const java = `public class IntentScheme {\n${helpers.join('\n')}\n  public static void main(String[] a) {\n${cases.map(([s, h]) => `    System.out.println(incomingAllowed(${q(s)}, ${q(h)}, "${H}"));`).join('\n')}\n${web.map(([s]) => `    System.out.println(webScheme(${q(s)}));`).join('\n')}\n  }\n}\n`;
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR_SSD || os.tmpdir(), 'intscheme-'));
  fs.writeFileSync(path.join(dir, 'IntentScheme.java'), java);
  const out = execFileSync('java', [path.join(dir, 'IntentScheme.java')], { encoding: 'utf8' }).trim().split('\n');
  cases.forEach(([s, h, want], k) => ok(out[k] === String(want), `incoming ${s}://${h} → ${want ? 'opens' : 'refused'}`, out[k]));
  web.forEach(([s, want], k) => ok(out[cases.length + k] === String(want), `fallback ${s}: → ${want ? 'loads' : 'refused'}`, out[cases.length + k]));
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
