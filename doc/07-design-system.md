# 07 — الـ Design System: الثيمات، والـ Accessibility، والـ RTL

## 1. المبادئ
1. **وضوح قبل الجمال:** أداة تشغيل، والحالة لازم تتفهم في ثانية.
2. **مفيش معلومة بتعتمد على اللون لوحده** (WCAG 1.4.1).
3. **كل لون token**، ومفيش hex جوه component.
4. **الثيمات الأربعة متساوية:** أي component بيتختبر فيهم كلهم.
5. **RTL مش ترجمة:** الـ layout كله بيتعكس صح.

## 2. الـ Tokens

### 2.1 هيكل الـ tokens (3 طبقات)
```
Primitive  →  --gray-50 … --gray-950, --blue-500, --orange-500 …   (قيم خام، مبتستخدمش مباشرة)
Semantic   →  --bg, --surface-1, --text, --accent, --status-ok …   (الـ components بتستخدم دول بس)
Component  →  --button-bg, --table-row-hover …                     (اختياري، للحالات الخاصة)
```
الثيم = mapping مختلف من **Semantic ← Primitive**، وبيتطبق بـ `data-theme` على `<html>`.

### 2.2 الـ Semantic tokens (القائمة الكاملة)
| Token | الاستخدام |
|---|---|
| `--bg` | خلفية الصفحة |
| `--surface-1` / `--surface-2` / `--surface-3` | cards، و popovers، و dialogs (الـ elevation) |
| `--border` / `--border-strong` | فواصل / حدود inputs |
| `--text` / `--text-muted` / `--text-disabled` | |
| `--text-on-accent` | نص على خلفية accent |
| `--accent` / `--accent-hover` / `--accent-subtle` | الأزرار الأساسية، والروابط، والـ selection |
| `--focus-ring` | دايرة الـ focus (لازم 3:1 ضد كل الـ surfaces) |
| `--status-live` | ● Live |
| `--status-ok` / `--status-warn` / `--status-error` / `--status-info` | الحالات |
| `--status-*-subtle` | خلفيات الـ badges |
| `--chart-1` … `--chart-8` | ألوان الـ charts |
| `--danger` / `--danger-hover` | أزرار الأفعال الخطيرة |

### 2.3 الـ Palette: آمنة لعمى الألوان
- **الـ status والـ charts مبنيين على Okabe-Ito:** 8 ألوان متصممة عشان تتميز مع Protanopia و Deuteranopia و Tritanopia.

| Okabe-Ito | Hex | الاستخدام المقترح |
|---|---|---|
| Black | `#000000` | – |
| Orange | `#E69F00` | `--status-warn`، و chart-1 |
| Sky blue | `#56B4E9` | `--status-info`، و chart-2 |
| Bluish green | `#009E73` | `--status-ok`، و chart-3 |
| Yellow | `#F0E442` | chart-4 (في الـ dark بس، لأن تباينه ضعيف على الأبيض) |
| Blue | `#0072B2` | `--accent` (light)، و chart-5 |
| Vermillion | `#D55E00` | `--status-error`، و chart-6 |
| Reddish purple | `#CC79A7` | `--status-live`، و chart-7 |

- **الدرجات بتتعدّل لكل ثيم** عشان تحقق الـ contrast (مثلاً `--status-ok` في الـ light أغمق من `#009E73` لما يكون نص). **الـ AI model لازم يحسب الـ contrast لكل زوج** (text على surface) **بسكريبت** في الـ CI، مش بالعين.
- **ممنوع:** أحمر وأخضر كفرق وحيد بين حالتين.

### 2.4 الحالات = Icon + نص + لون
| الحالة | Icon (lucide) | نص | Token |
|---|---|---|---|
| Live | نقطة (بتنبض لو مفيش reduced-motion) | "Live" | `--status-live` |
| Recording | `circle-dot` | "Recording 05:31" | `--status-error` |
| OK / Healthy | `check-circle` | "Healthy" | `--status-ok` |
| Warning / Degraded | `alert-triangle` | "Degraded" | `--status-warn` |
| Error / Failed | `x-circle` | "Failed" + السبب | `--status-error` |
| Info / Pending | `info` / `loader` | "Starting" | `--status-info` |
| Muted | `mic-off` | tooltip "Muted" + `aria-label` | `--text-muted` |
| Stale | `clock-alert` | "Stale" | `--status-warn` |

### 2.5 الـ Charts
- كل series ليها: **لون + شكل marker** (●، و ▲، و ■، و ◆) **+ نمط خط** (solid، و dashed، و dotted).
- **Direct labels** على آخر نقطة في الخط، بدل الاعتماد على الـ legend.
- **"View as table"** لكل chart (D15)، و tooltip بالكيبورد.
- Grid lines خفيفة (`--border`)، والأرقام بفاصل آلاف حسب اللغة.

## 3. الثيمات

| Theme | التفاصيل |
|---|---|
| **Light** | `--bg` أبيض مايل للرمادي، و surfaces بيضاء، و text قريب من الأسود (مش `#000`) |
| **Dark** | `--bg` قريب من `#0B0D10`، و **الـ surfaces بتفتح كل ما تعلى** (elevation)، والألوان المشبعة متخففة، و text مش أبيض صافي (`#E6E8EB`) |
| **System** | بيتبع `prefers-color-scheme` ويتغير لو النظام اتغير |
| **High contrast** | borders أوضح (2px)، و contrast ≥ 7:1 للنص، ومفيش subtle backgrounds. وبيتفعّل تلقائي مع `prefers-contrast: more` أو `forced-colors: active` |

**القواعد:**
- الاختيار بيتحفظ في `localStorage` + **سكريبت صغير inline في `<head>`** بيطبّق الثيم **قبل الـ render** (من غير flash).
- `color-scheme: light dark` على `:root` عشان الـ scrollbars والـ form controls تمشي مع الثيم.
- الـ `forced-colors` (Windows High Contrast): الـ components ما تكسرش، والـ icons بتستخدم `currentColor`.

## 4. WCAG 2.2 AA — Checklist إلزامي

| المعيار | المطلوب | يتختبر إزاي |
|---|---|---|
| 1.4.3 Contrast (نص) | ≥ 4.5:1 (عادي)، و ≥ 3:1 (كبير)، في **كل** ثيم | script في الـ CI على الـ tokens + axe |
| 1.4.11 Non-text contrast | ≥ 3:1 للـ borders الفاعلة، والـ icons، والـ focus ring | script + يدوي |
| 1.4.1 Use of color | مفيش معلومة باللون بس | review + simulators |
| 2.1.1 Keyboard | كل حاجة بالكيبورد | Playwright keyboard tests |
| 2.4.3 Focus order | منطقي، والـ dialogs بتحبس الـ focus وترجعه | Radix + tests |
| 2.4.7 / 2.4.11 Focus visible / not obscured | ring واضح، ومش مستخبي ورا sticky header | `scroll-padding-top` |
| 2.5.7 Dragging | أي سحب ليه بديل (مهم للـ timeline zoom والـ flow builder) | review |
| 2.5.8 Target size | ≥ 24×24px، والأزرار الأساسية 36–44px | lint بصري |
| 1.4.10 Reflow | يشتغل على 320px و zoom 400% من غير scroll أفقي (إلا الجداول) | Playwright |
| 1.4.12 Text spacing | ميتكسرش مع زيادة المسافات | |
| 4.1.2 / 4.1.3 Name, role, value / Status messages | ARIA صح، و `aria-live="polite"` للتحديثات المهمة (participant left، و egress failed) **مع throttling** عشان الـ screen reader ميغرقش | NVDA + VoiceOver |
| 2.2.1 Timing | تحذير قبل انتهاء الـ session + تمديد | |
| 3.3.1 / 3.3.3 Errors | رسالة بالنص جنب الحقل + اقتراح للحل | |
| 2.3.3 / reduced motion | `prefers-reduced-motion`: مفيش pulse ولا animations للـ transitions | |
| 3.1.1 / 3.1.2 Language | `lang="ar"` أو `lang="en"` على `<html>`، و `lang` على أي جزء بلغة مختلفة | |

## 5. RTL و i18n

| القاعدة | التفاصيل |
|---|---|
| `dir` | `<html dir="rtl" lang="ar">` بيتغير مع اللغة من غير reload |
| CSS | **logical properties بس**: `ms-*`، و `me-*`، و `ps-*`، و `pe-*`، و `start-*`، و `end-*` في Tailwind. **ممنوع** `ml-*`، و `mr-*`، و `left-*`، و `right-*` (lint rule) |
| Icons | الاتجاهية بتتعكس (`chevron`، و `arrow`، و `back`، و `log-out`). الباقي لأ (`play`، و `check`، و `mic`) |
| IDs و codes و JSON و URLs | دايماً `dir="ltr"` + `<bdi>` لما تكون جوه جملة عربي |
| الأرقام | **أرقام لاتينية (0-9)** في كل حاجة (`numberingSystem: 'latn'`)، عشان الـ IDs والنسخ |
| التواريخ | `Intl.DateTimeFormat(locale, { numberingSystem: 'latn' })`، والـ timezone ظاهر |
| الجمع | ICU MessageFormat (العربي فيه zero و one و two و few و many و other) |
| الخطوط | **IBM Plex Sans Arabic** (عربي) + **IBM Plex Sans** (لاتيني) + **IBM Plex Mono** (IDs). عيلة واحدة متناسقة، و self-hosted (مش Google Fonts CDN) |
| Charts | محور الزمن **دايماً** من الشمال لليمين حتى في RTL (عرف عالمي للزمن)، والـ labels بالعربي |
| Timeline (Session) | نفس القاعدة: الزمن LTR |
| ملفات الترجمة | `ar.json` و `en.json` بنفس الـ keys. CI بيفشل لو فيه key ناقص في أي لغة |

## 6. Typography و Spacing
- **Type scale:** 12 / 13 / 14 (base) / 16 / 20 / 24 / 30. الـ line-height 1.5 للنص، و 1.25 للعناوين. **العربي بيحتاج line-height أعلى شوية (1.6).**
- **Spacing:** grid 4px (4، و 8، و 12، و 16، و 24، و 32، و 48).
- **Radius:** 6px (inputs و buttons)، و 10px (cards)، و 14px (dialogs).
- **Density:** وضعين (Comfortable / Compact) للجداول، والاختيار بيتحفظ.

## 7. مكتبة الـ Components (أقل حاجة مطلوبة)
Button (primary، و secondary، و ghost، و danger، و icon) · Input · Select · Combobox · Checkbox · Switch · Radio · Slider · Textarea · JSON editor (CodeMirror، LTR) · Dialog · AlertDialog (destructive) · Drawer · Popover · Tooltip · Dropdown menu · Tabs · Badge (status) · Toast · Data table · Pagination · Skeleton · Empty state · Error state · Stat card · Chart wrapper (مع View as table) · Timeline · Copy button · Code/ID text · Time (relative/absolute) · Command palette · Breadcrumbs · Page header · Banner.

**كلهم مبنيين على Radix primitives** (الـ focus management والـ ARIA جاهزين) و **Storybook** بيعرض كل component في الثيمات الأربعة × RTL/LTR.
