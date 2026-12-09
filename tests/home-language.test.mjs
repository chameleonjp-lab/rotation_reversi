import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../assets/js/i18n.js", import.meta.url), "utf8")
  .replace(/^export \{[^\n]+\};$/m, "");
const bootstrap = (languages, saved, fail = false, language = languages[0]) => {
  const c = vm.createContext({
    navigator: { languages, language },
    localStorage: { getItem() { if (fail) throw Error("Unavailable"); return saved; } }
  });
  return vm.runInContext(source + "\nloadSavedLang(); currentLang;", c);
};
test("browser preferences, legacy codes and Chinese script variants", () => {
  const cases = Object.entries({
    "ja-JP":"ja", "en-GB":"en", "es-MX":"es", "pt-BR":"pt", "zh-Hans-SG":"zh-CN",
    "fr-FR":"fr", "de-AT":"de", "ko-KR":"ko", "ru-RU":"ru", "it-IT":"it",
    "zh-Hant-HK":"zh-TW", "id-ID":"id", "tr-TR":"tr", "vi-VN":"vi", "th-TH":"th",
    "zh-TW":"zh-TW", "zh-MO":"zh-TW", "zh-Hans-HK":"zh-CN", "zh-Hant-CN":"zh-TW",
    "ar-EG":"ja"
  });
  for (const [locale, expected] of cases) assert.equal(bootstrap([locale]), expected, locale);
  assert.equal(bootstrap(["not_locale", "ar-EG", "fr-CA"]), "fr");
  assert.equal(bootstrap([], undefined, false, "de-DE"), "de");
});
test("the local manual setting wins; corrupt or unavailable storage does not", () => {
  for (const code of ["ja","en","es","pt","zh-CN","fr","de","ko","ru","it","zh-TW","id","tr","vi","th"]) {
    assert.equal(bootstrap(["en-US"], code), code);
  }
  assert.equal(bootstrap(["fr-FR"], "constructor"), "fr");
  assert.equal(bootstrap(["fr-FR"], "ja", true), "fr");
});

test("Home has a direct link to the Lab and translates it in every locale", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="home-more-games"[^>]+href="https:\/\/chameleonjp-lab\.github\.io\/chameleonjp_lab\/">その他のゲーム<\/a>/);
  const labels = vm.runInNewContext(source + "\nLANG_ORDER.map(({code}) => I18N[code].moreGames);");
  assert.equal(labels.length, 15);
  assert.ok(labels.every(label => typeof label === "string" && label.trim()));
  assert.equal(new Set(labels).size, 15);
});
