/* ================================================================
   script.js — واجهة متجر بوشي (النسخة الآمنة)
   ----------------------------------------------------------------
   ما تغيّر عن النسخة القديمة (6500 سطر ← حوالي 1700):
   • حُذفت البيانات المدمجة (CATEGORIES/PRODUCTS): البيانات تأتي من db.js
     (Supabase ← نسخة محفوظة ← catalog.json) في window.__DB قبل تحميل هذا الملف.
   • الأسعار تُحسب في الخادم عند الطلب (create_order)؛ حسابات المتصفح للعرض فقط.
   • الكوبونات تُتحقق من الخادم (validate_coupon) ولم تعد ظاهرة في الكود.
   • كل نص قادم من البيانات يُهرَّب بدالة esc() قبل إدراجه في innerHTML (XSS).
   • حُذفت لوحة #admin القديمة؛ الإدارة في admin.html بتسجيل دخول.
   ================================================================ */

// [أمان] db.js يضمن وجود window.__DB قبل تحميل هذا الملف
if (!window.__DB) { throw new Error("catalog not loaded (db.js)"); }

// 1) رقم واتساب لاستقبال الطلبات — يأتي من جدول settings (المفتاح whatsapp)
//    نُبقي الأرقام فقط لأن رابط wa.me يتطلب صيغة دولية بلا + أو مسافات
const WHATSAPP_NUMBER = String((window.__DB.settings && window.__DB.settings.whatsapp) || "963998450166").replace(/\D/g, "");

// 2) تهريب HTML: يُستعمل على أي قيمة نصّية تدخل قوالب innerHTML
//    (اسم منتج، وصف، اسم فئة…) فلا يمكن حقن <script> أو onerror= عبر البيانات.
function esc(s){
  return String(s == null ? "" : s).replace(/[&<>"'`]/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c]));
}

// 3) الفئات والمنتجات (من قاعدة البيانات عبر db.js)
//    الفئة:  { id, name, image, subcategories:[{id,name,image}] }
//    المنتج: { id, name, category, sub, desc, image, badge, overlay,
//              variantGroups:[{ id, name, options:[{ id, name, price, image,
//                               override, oldPrice, priceBy }] }] }
//    - category/sub = معرّفا الفئة والفرع (مضمونان بمفتاح أجنبي مركّب في القاعدة).
//    - السعر النهائي = مجموع الخيارات المختارة، وخيار override يلغي الباقي (راجع getLineUnitPrice).
const CATEGORIES = window.__DB.categories;
const PRODUCTS = window.__DB.products;


/* ================================================================
   [جديد] عرض الأسعار بعملتين (USD + SYP)
   ----------------------------------------------------------------
   - الأسعار الأصلية في PRODUCTS تبقى بالدولار دون أي تغيير.
   - سعر الصرف يُقرأ من window.SYP_RATE (ملف rate.js) ويُطبَّق على كل
     المنتجات. السعر بالليرة لا يُخزَّن أبدًا: يُحسب لحظة العرض فقط:
         SYP = USD × سعر الصرف
   - السلة والطلب وواتساب تبقى محسوبة بالدولار كما كانت؛ الليرة
     تُعرض كمعلومة إضافية فقط.
   ================================================================ */
let sypRate = Number(window.SYP_RATE) || 0;   // سعر الصرف الحالي (0 = إخفاء الليرة)

function setSypRate(v){
  const n = Number(v);
  sypRate = (isFinite(n) && n > 0) ? n : 0;
  refreshSypPrices();
  if (typeof renderCart === "function") renderCart();
  if (typeof currentModalProductId !== "undefined" && currentModalProductId) updateModalPrice();
}
function toSyp(usd){ return Math.round(usd * sypRate); }
function formatSyp(usd){ return toSyp(usd).toLocaleString("en-US") + " ل.س"; }
// نص السعر بالليرة فقط (فارغ إن لم يُحدَّد سعر صرف) — الدولار لم يعد يظهر بالواجهة
function sypText(usd){ return sypRate > 0 ? formatSyp(usd) : ""; }

// سطر سعر الليرة — data-usd يحمل سعر الدولار فقط (لا سعر محوّل مخزَّن)
function sypLineHTML(usd, cls){
  return sypRate > 0
    ? `<span class="syp-line ${cls || ""}" data-usd="${usd}"><bdi>${formatSyp(usd)}</bdi></span>`
    : `<span class="syp-line ${cls || ""}" data-usd="${usd}" hidden></span>`;
}
// يحدّث كل أسطر الليرة الظاهرة في الصفحة فور تغيير سعر الصرف
function refreshSypPrices(){
  document.querySelectorAll(".syp-line[data-usd]").forEach(el => {
    const usd = parseFloat(el.dataset.usd);
    if (sypRate > 0 && isFinite(usd)){ el.hidden = false; el.innerHTML = `<bdi>${formatSyp(usd)}</bdi>`; }
    else el.hidden = true;
  });
}

/* ================================================================
   الحالة (State)
   ================================================================ */
const CART_STORAGE_KEY = "boshi_cart"; // مفتاح تخزين السلة في المتصفح

function loadCart(){
  try {
    const saved = localStorage.getItem(CART_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    // تعديل: توافق مع سلات قديمة محفوظة قبل إضافة خيار الغطاء (لم يكن
    // لديها حقل "lid") — نفترض لها "بدون غطاء" حتى لا يتعطل السعر.
    return parsed.map(item => ({ ...item, lid: item.lid || "no-lid" }));
  } catch (e){
    return [];
  }
}

function saveCart(){
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  } catch (e){
    // تجاهل أي خطأ في التخزين (مثلاً وضع التصفح الخفي)
  }
}

/* تعديل (جديد — نافذة تفاصيل المنتج):
   أصبح كل عنصر في السلة يحمل حقل "lid" إضافي يحدد خيار الغطاء
   المختار لهذا السطر: "no-lid" (بدون غطاء) أو "with-lid" (مع غطاء).
   الشكل الآن: { id, qty, lid }.
   لأن نفس المنتج قد يُضاف مرة "بدون غطاء" ومرة "مع غطاء"، نستخدم
   مفتاحًا مركّبًا lineKey = `${id}__${lid}` لتمييز كل سطر في السلة
   عن الآخر (راجع دالة lineKey() ودالة findCartLine() بالأسفل). */
let cart = loadCart();        // { id, qty, lid } — تُحمّل من التخزين المحلي إن وُجدت
let activeCategory = null;    // null = عرض كل الفئات الرئيسية
let activeSub = null;         // null = عرض أفرع الفئة الرئيسية المختارة
let searchQuery = "";

/* ================================================================
   تعديل (جديد كبير): نظام "الخيارات/الأزرار" العام لكل منتج (Variants)
   ================================================================
   بدل نظام "بدون غطاء / بغطاء" الثابت بس، أصبح أي منتج قادر يملك أي
   عدد من الأزرار (غطاء فقط، دزينة، طرد، مقاس 9، مقاس 6، مقاس 4، ...)
   كل زر له اسمه وسعره وصورته الخاصة، عن طريق حقل "variants" بمصفوفة
   PRODUCTS (شوف مثال المنتج p1 تحت لطريقة الاستخدام بالتفصيل).

   دالة getProductVariants(product) هي المصدر الوحيد لكل الأزرار:
   - إذا كان عند المنتج مصفوفة variants (بها عنصر واحد على الأقل) تُستخدم
     هي كما هي (كل عنصر: id, name, price, image).
   - إذا لم تكن موجودة، نبني تلقائيًا أزرار "بدون غطاء/بغطاء" القديمة
     من نفس الحقول القديمة (price + lidSurcharge + imageNoLid/imageWithLid
     + lidNoLabel/lidWithLabel) حتى تبقى كل المنتجات القديمة تعمل بدون
     أي تعديل عليها. وإذا كان hasLidOption:false يُرجع خيارًا واحدًا فقط
     (بدون أي زيادة سعر).
   ================================================================ */
// الرقم الافتراضي لزيادة "مع غطاء" — يُستخدم فقط للمنتجات القديمة التي
// ما عندها مصفوفة variants ولا حقل lidSurcharge خاص بها.
const DEFAULT_LID_SURCHARGE = 2.00;

function getProductVariants(product){
  // 1) نظام الأزرار المخصص (الجديد) — إن وُجد نستخدمه مباشرة كما هو
  if (Array.isArray(product.variants) && product.variants.length > 0){
    return product.variants.map(v => ({
      id: v.id,
      name: v.name,
      price: v.price,
      image: v.image || product.image
    }));
  }
  // 2) منتج بلا أي خيار غطاء إطلاقًا (hasLidOption:false) → خيار واحد بس
  if (product.hasLidOption === false){
    return [{ id: "no-lid", name: product.lidNoLabel || "بدون غطاء", price: product.price, image: product.image }];
  }
  // 3) التوافق مع النظام القديم (بدون غطاء / بغطاء) لأي منتج بلا variants
  const surcharge = product.lidSurcharge !== undefined ? product.lidSurcharge : DEFAULT_LID_SURCHARGE;
  return [
    { id: "no-lid",   name: product.lidNoLabel   || "بدون غطاء", price: product.price,             image: product.imageNoLid   || product.image },
    { id: "with-lid", name: product.lidWithLabel || "بغطاء",     price: product.price + surcharge, image: product.imageWithLid || product.image },
  ];
}

/* ================================================================
   ★★★ تعديل (جديد كبير): "مجموعات" خيارات يمكن دمجها مع بعضها ★★★
   ================================================================
   قبل هذا التعديل، كانت كل أزرار المنتج (بدون غطاء / مع غطاء / غطاء
   فقط / دزينة / طرد / مقاس 9 / مقاس 6 / مقاس 4 ...) بقائمة واحدة
   يُختار منها زر واحد بس في نفس الوقت.

   الآن صار ممكن تقسيم أزرار أي منتج إلى عدة "مجموعات" منفصلة، ويختار
   العميل زر واحد من كل مجموعة بنفس الوقت، فتُدمج الاختيارات مع بعضها.
   مثال منطقي (مطابق لمنتج القهوة p1 بالأسفل):
     - مجموعة "الغطاء"  → بدون غطاء / مع غطاء / غطاء فقط
     - مجموعة "المقاس"  → مقاس 9 / مقاس 6 / مقاس 4
     - مجموعة "الكمية"  → قطعة مفردة / دزينة / طرد
   فيصير العميل قادر يختار مثلًا: "بدون غطاء" + "مقاس 4" + "قطعة مفردة"
   بنفس الوقت، وتُجمع كل الأزرار المختارة لحساب السعر النهائي.

   كيف تُضيف مجموعات لمنتج:
   ------------------------------------------------------------------
   أضف لأي منتج بمصفوفة PRODUCTS حقل "variantGroups" (مصفوفة مجموعات)
   بدل حقل "variants" العادي (المكوّن من مجموعة واحدة فقط). كل مجموعة:

     id      → معرّف داخلي فريد للمجموعة (بدون فراغات، لا تكرره داخل
               نفس المنتج) — مثال: "lid", "size", "packaging".
     name    → العنوان الظاهر فوق أزرار هذه المجموعة (مثال: "الغطاء").
     options → مصفوفة الأزرار داخل هذه المجموعة، وكل زر له 4 حقول
               بالضبط مثل نظام "variants" القديم:
                 id    → معرّف فريد للزر داخل مجموعته (لا داعي يكون
                         فريدًا عبر كل المنتج، بس فريد داخل مجموعته هو).
                 name  → النص الظاهر على الزر.
                 price → قيمة هذا الزر (شوف "طريقة حساب السعر" بالأسفل
                         لفهم كيف تُستخدم هذه القيمة بالضبط).
                 image → (اختياري) صورة تظهر عند اختيار هذا الزر تحديدًا.
                 override → (اختياري، true/false) اشرحها بالتفصيل تحت.

   طريقة حساب السعر النهائي:
   ------------------------------------------------------------------
   1) الوضع العادي (بدون أي زر عليه override:true من ضمن الأزرار
      المختارة حاليًا): السعر النهائي = مجموع (price) كل الأزرار
      المختارة، زر واحد من كل مجموعة. مثال: لو "بدون غطاء" = 0 و
      "مقاس 9" = 9.99 و"قطعة مفردة" = 0 → السعر = 0+9.99+0 = 9.99$.
      بهذا الأسلوب تقدر تخلي مجموعة معينة (مثل "المقاس") تحمل السعر
      الأساسي الكامل، ومجموعة ثانية (مثل "الغطاء") تحمل فرق بسيط
      يُضاف فوقه (مثال: مع غطاء = +2.5).

   2) وضع "الاستبدال الكامل" (override:true): إذا كان أحد الأزرار
      المختارة (بأي مجموعة) عليه override:true، يصبح السعر النهائي
      = مجموع أسعار الأزرار المختارة التي عليها override:true فقط،
      ويتم تجاهل كل باقي المجموعات نهائيًا. هذا مفيد جدًا لأزرار مثل
      "دزينة" أو "طرد" أو "غطاء فقط" التي تمثل سعرًا ثابتًا بحد ذاته
      ولا علاقة له بالمقاس/الغطاء المختار — تمامًا كما كانت هذه
      الأزرار تعمل قبل هذا التعديل (سعر ثابت مستقل).
      ⚠️ ملاحظة: عند اختيار زر override، تظهر رسالة صغيرة تلقائيًا تحت
      السعر بالنافذة (راجع #variantOverrideNote بالجافاسكربت) توضّح
      للعميل أن هذا السعر ثابت بغض النظر عن باقي الأزرار المختارة.

   ملاحظات إضافية:
   ------------------------------------------------------------------
   - أول خيار بكل مجموعة = الخيار المختار تلقائيًا لتلك المجموعة عند
     فتح نافذة المنتج لأول مرة.
   - منتج بمجموعة واحدة فقط بداخلها زر واحد بس → لا تظهر له أي أزرار
     اختيار إطلاقًا بنافذته (تمامًا كالسابق).
   - أي منتج لم تضف له "variantGroups" يستمر يعمل تمامًا كما كان
     (نظام "variants" العادي، أو نظام "بدون غطاء/مع غطاء" الأقدم)
     دون أي تغيير عليه — الكود بالأسفل يدعم الحالتين معًا تلقائيًا.
   ================================================================ */

// دالة موحّدة: تُرجع "مجموعات" الخيارات لأي منتج، بغض النظر إن كان
// يستخدم النظام الجديد (variantGroups) أو القديم (variants/الغطاء).
// - إذا كان عند المنتج variantGroups تُرجع كما هي.
// - غير ذلك، تُغلّف نتيجة getProductVariants() القديمة بمجموعة واحدة
//   وهمية اسمها الداخلي "option" حتى تعمل بقية الدوال بالأسفل بنفس
//   الطريقة تمامًا مع كل المنتجات (القديمة والجديدة) دون أي تفريق.
function getVariantGroups(product){
  if (Array.isArray(product.variantGroups) && product.variantGroups.length > 0){
    return product.variantGroups;
  }
  return [{ id: "option", name: "اختر النوع", options: getProductVariants(product) }];
}

// فاصلان داخليان لبناء "معرّف مركّب" يجمع اختيار كل مجموعات المنتج
// بسلسلة نصية واحدة (تُستخدم لتمييز سطر السلة id="lid" كما كان سابقًا).
// لا داعي لتعديل هذين الفاصلين.
const VARIANT_GROUP_SEP = "|";
const VARIANT_PAIR_SEP  = ":";

// يبني المعرّف المركّب من اختيارات كل المجموعات: {groupId: optionId, ...}
// ملاحظة مهمة: لو كان عند المنتج مجموعة واحدة فقط (كل المنتجات القديمة)
// يبقى المعرّف كما كان تمامًا (بدون أي بادئة) حتى لا تنكسر السلة
// المحفوظة سابقًا بمتصفح العميل (localStorage) لأي منتج قديم.
function buildVariantId(groups, selection){
  if (groups.length === 1) return selection[groups[0].id];
  return groups.map(g => `${g.id}${VARIANT_PAIR_SEP}${selection[g.id]}`).join(VARIANT_GROUP_SEP);
}

// يفكّ المعرّف المركّب إلى {groupId: optionId, ...} — عكس buildVariantId()
function parseVariantId(groups, variantId){
  if (groups.length === 1) return { [groups[0].id]: variantId };
  const map = {};
  String(variantId || "").split(VARIANT_GROUP_SEP).forEach(pair => {
    const idx = pair.indexOf(VARIANT_PAIR_SEP);
    if (idx === -1) return;
    map[pair.slice(0, idx)] = pair.slice(idx + 1);
  });
  return map;
}

// يرجع الخيار المختار الفعلي (object) داخل كل مجموعة، حسب المعرّف المركّب.
// كل عنصر بالنتيجة: { group, option }
function getSelectedOptions(product, variantId){
  const groups = getVariantGroups(product);
  const selection = parseVariantId(groups, variantId);
  return groups.map(g => {
    const opt = g.options.find(o => o.id === selection[g.id]) || g.options[0];
    return { group: g, option: opt };
  });
}

// المعرّف المركّب الافتراضي لمنتج معيّن: أول خيار بكل مجموعة
function getDefaultVariantId(product){
  const groups = getVariantGroups(product);
  const selection = {};
  groups.forEach(g => { selection[g.id] = g.options[0].id; });
  return buildVariantId(groups, selection);
}

// يبحث عن خيار معيّن (بمعرّفه) داخل أزرار منتج معيّن، ويرجع أول خيار كبديل احتياطي
// (ما زالت موجودة لأي كود قديم قد يستدعيها لمنتج بمجموعة واحدة فقط)
function findVariant(product, variantId){
  const variants = getProductVariants(product);
  return variants.find(v => v.id === variantId) || variants[0];
}

// يحسب السعر الفعلي لسطر في السلة حسب كل الأزرار المختارة (بكل المجموعات)
// راجع الشرح الكامل لطريقة الحساب فوق تعريف getVariantGroups().
/* ★ جديد: "priceBy" — سعر زر يتغيّر حسب زر مختار في مجموعة أخرى.
   مثال: دزينة بسعر مختلف لكل مقاس:
     { "id":"dozen", "name":"دزينة", "price":95, "override":true,
       "priceBy": { "lid": { "no-lid":95, "with-lid":80, "lid-only":60 } } }
   - "lid" = معرّف المجموعة التي يعتمد عليها السعر (مجموعة المقاس).
   - مفاتيح الداخل = معرّفات أزرار تلك المجموعة، وقيمتها سعر هذا الزر معها.
   - إن لم يُذكر المقاس المختار هناك، يُستخدم "price" العادي كاحتياط. */
function getOptionPrice(option, selection){
  if (option.priceBy && selection){
    for (const groupId in option.priceBy){
      const map = option.priceBy[groupId];
      const picked = selection[groupId];
      if (map && picked !== undefined && typeof map[picked] === "number") return map[picked];
    }
  }
  return option.price;
}

function getLineUnitPrice(product, lid){
  const chosen = getSelectedOptions(product, lid);
  const selection = parseVariantId(getVariantGroups(product), lid);
  const priceOf = c => getOptionPrice(c.option, selection);
  const overrides = chosen.filter(c => c.option.override === true);
  if (overrides.length > 0){
    return overrides.reduce((sum, c) => sum + priceOf(c), 0);
  }
  return chosen.reduce((sum, c) => sum + priceOf(c), 0);
}

// يرجع الاسم الظاهر للخيار المختار (لعرضه بالسلة/ملخص الطلب/رسالة واتساب)
// لمنتج بأكثر من مجموعة، يجمع أسماء كل الأزرار المختارة بفاصلة "، "
// مثال: "بدون غطاء، مقاس 4، قطعة مفردة"
function getVariantLabel(product, lid){
  const chosen = getSelectedOptions(product, lid);
  return chosen.map(c => c.option.name).join("، ");
}

// هل من ضمن الأزرار المختارة حاليًا لمنتج معيّن زر واحد على الأقل عليه
// override:true؟ (تُستخدم لإظهار رسالة "السعر ثابت..." بنافذة المنتج)
function hasOverrideSelected(product, lid){
  return getSelectedOptions(product, lid).some(c => c.option.override === true);
}

// يبني مفتاحًا فريدًا لكل (منتج + خيار غطاء) لتمييز أسطر السلة عن بعضها.
function lineKey(id, lid){
  return `${id}__${lid}`;
}

// يبحث عن سطر موجود مسبقًا في السلة بنفس المنتج ونفس خيار الغطاء.
function findCartLine(id, lid){
  return cart.find(item => item.id === id && item.lid === lid);
}

/* ================================================================
   مراجع عناصر DOM
   ================================================================ */
const shopBreadcrumb = document.getElementById("shopBreadcrumb");
const productsGrid = document.getElementById("productsGrid");

/* تعديل (جديد — تدقيق شامل لمشكلة "القفز إلى الفوتر"):
   تحققنا من كامل الصفحة ولا يوجد أي id مكرر ولا أي href="#..." خاطئ يشير
   للفوتر عن طريق الغلط (الرابط الوحيد لـ #footer هو رابط "تواصل معنا" نفسه
   وهو مقصود). السبب الحقيقي الوحيد كان طريقة التمرير: scrollIntoView كانت
   أحيانًا "تُكمل" التمرير حتى نهاية الصفحة (الفوتر) إذا كانت شبكة المنتجات
   قصيرة. لضمان عدم تكرار ذلك نهائيًا، أصبح كل تمرير لقسم "المتجر" يمر من
   هذه الدالة الموحّدة بدل استدعاء scrollIntoView مباشرة في أكثر من مكان،
   وهي تحسب المكان الصحيح يدويًا مع مراعاة ارتفاع الهيدر الملتصق (sticky).
   إذا أردت تغيير سلوك التمرير مستقبلًا، عدّل هنا فقط في مكان واحد. */
function scrollToProducts(){
  const section = document.getElementById("products");
  const headerEl = document.querySelector(".site-header");
  const headerOffset = headerEl ? headerEl.offsetHeight : 0;
  const targetTop = section.getBoundingClientRect().top + window.scrollY - headerOffset - 12;
  window.scrollTo({ top: Math.max(targetTop, 0), behavior: "smooth" });
}
const cartItemsEl = document.getElementById("cartItems");
const cartTotalEl = document.getElementById("cartTotal");
const cartCountEl = document.getElementById("cartCount");
const cartDrawer = document.getElementById("cartDrawer");
const overlay = document.getElementById("overlay");
// تعديل (جديد): عناصر مربع كود الحسم وصفوف المجموع الفرعي/الحسم
const cartSummaryRowsEl = document.getElementById("cartSummaryRows");
const couponInputEl = document.getElementById("couponInput");
const applyCouponBtnEl = document.getElementById("applyCouponBtn");
const couponMsgEl = document.getElementById("couponMsg");
const toast = document.getElementById("toast");
const toastMsg = document.getElementById("toastMsg");
const checkoutModal = document.getElementById("checkoutModal");
const checkoutSummary = document.getElementById("checkoutSummary");

/* مراجع عناصر نافذة تفاصيل المنتج (Product Modal) */
const productModal        = document.getElementById("productModal");
const productModalImg     = document.getElementById("productModalImg");
const productModalTitle   = document.getElementById("productModalTitle");
const productModalPrice   = document.getElementById("productModalPrice");
const variantOverrideNote = document.getElementById("variantOverrideNote"); // رسالة "السعر ثابت..." — راجع updateModalPrice()
const productModalDesc    = document.getElementById("productModalDesc");
const lidOptionGroup      = document.getElementById("lidOptionGroup"); // الحاوية اللي فيها الأزرار، تُخفى بالكامل لمنتج له خيار واحد بس
const lidOptionCards      = document.getElementById("lidOptionCards"); // الحاوية اللي تُبنى فيها الأزرار ديناميكيًا
const productModalAddBtn  = document.getElementById("productModalAddBtn");

/* تعديل (جديد): صورة المنتج المكبّرة تُقرأ الآن مباشرة من الخيار (variant)
   المختار حاليًا عبر findVariant(product, lid).image — كل خيار يحمل صورته
   الخاصة به (أو صورة المنتج الافتراضية إن لم تُحدَّد له صورة). */

// تعديل (جديد): عناصر التحكم بالكمية داخل نافذة المنتج
const modalQtyInput       = document.getElementById("modalQtyInput");
const modalQtyDec         = document.getElementById("modalQtyDec");
const modalQtyInc         = document.getElementById("modalQtyInc");

// يحمل معرّف المنتج المعروض حاليًا داخل النافذة (null إن كانت مغلقة)
let currentModalProductId = null;
// ملاحظة: متغيّر اختيار الأزرار الفعلي أصبح الآن currentSelection
// (تعريفه بالأسفل قرب renderModalVariantOptions) — يدعم أكثر من مجموعة
// اختيار بنفس الوقت بدل نص واحد فقط كالسابق.
// تعديل (جديد): الكمية المختارة حاليًا داخل نافذة المنتج (تُعاد لـ 1 كل مرة تُفتح فيها)
let currentModalQty = 1;

document.getElementById("year").textContent = new Date().getFullYear();

/* ================================================================
   أدوات مساعدة للفئات
   ================================================================ */
function getCategory(id){ return CATEGORIES.find(c => c.id === id); }
function getSub(cat, subId){ return cat ? cat.subcategories.find(s => s.id === subId) : null; }
function categoryName(id){
  const cat = getCategory(id);
  return cat ? cat.name : id;
}
function subName(catId, subId){
  const cat = getCategory(catId);
  const sub = getSub(cat, subId);
  return sub ? sub.name : subId;
}

/* ================================================================
   المتحكم الرئيسي بالعرض
   تعديل (جديد حسب الطلب): الصفحة الرئيسية ترجع تعرض كل الأقسام مع
   بعضها كقائمة (بدون منتجات). بالضغط على قسم مُعيّن تظهر منتجات هذا
   القسم فقط، ومعها (إن وُجدت أفرع/أنواع مثل بغطاء/بدون غطاء/فقط غطاء)
   أزرار تبويب لتصفية النوع — كل هذا على نفس الشاشة دون الانتقال لصفحة
   منفصلة. البحث يبقى يعرض نتيجة مُصفّاة مسطّحة كما هو.
   ================================================================ */
function renderShop(){
  clearChunkSentinel();
  if (searchQuery.trim() !== ""){
    renderBreadcrumb([{ label: "نتائج البحث" }]);
    renderProductList(PRODUCTS.filter(p => matchesSearch(p, searchQuery)), true);
    return;
  }

  if (!activeCategory){
    renderBreadcrumb([{ label: "كل الأقسام" }]);
    renderCategoryGrid();
    return;
  }

  const cat = getCategory(activeCategory);
  if (!cat){ activeCategory = null; renderShop(); return; }

  renderBreadcrumb([
    { label: "كل الأقسام", onClick: () => { activeCategory = null; activeSub = null; renderShop(); } },
    { label: cat.name }
  ]);
  renderCategoryProducts(cat);
}

function matchesSearch(p, q){
  const query = q.toLowerCase();
  return p.name.toLowerCase().includes(query) || p.desc.toLowerCase().includes(query);
}

/* ================================================================
   عرض: مسار التنقّل (Breadcrumb)
   ================================================================ */
function renderBreadcrumb(trail){
  shopBreadcrumb.innerHTML = trail.map((t, i) => {
    const isLast = i === trail.length - 1;
    const sep = i > 0 ? `<span class="crumb-sep">/</span>` : "";
    if (isLast || !t.onClick){
      return `${sep}<span class="crumb-current">${esc(t.label)}</span>`;
    }
    return `${sep}<button class="crumb-link" data-idx="${i}">${esc(t.label)}</button>`;
  }).join("");

  shopBreadcrumb.querySelectorAll(".crumb-link").forEach((btn, i) => {
    btn.addEventListener("click", trail[i].onClick);
  });
}

/* ================================================================
   عرض: قائمة كل الأقسام الرئيسية (الشاشة الرئيسية للمتجر)
   ================================================================ */
function renderCategoryGrid(){
  // هذه القائمة تُبنى تلقائيًا بالكامل من مصفوفة CATEGORIES في الأعلى.
  productsGrid.className = "";

  let html = `<div class="category-list">` + CATEGORIES.map(cat => {
    const count = PRODUCTS.filter(p => p.category === cat.id).length;
    return `
    <div class="category-list-item" data-cat="${esc(cat.id)}">
      <span class="cat-list-name">${esc(cat.name)}</span>
      <span class="cat-list-count">${count ? count + " منتج" : "قريبًا"}</span>
      <svg class="cat-list-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
    </div>`;
  }).join("") + `</div>`;

  /* تعديل (جديد حسب الطلب): تحت قائمة الأقسام، تُعرض كل المنتجات مع
     بعضها "مخربطة" (مُبعثرة عشوائيًا) دون أي تجميع أو ترتيب حسب القسم —
     فقط في الشاشة الرئيسية للمتجر (عندما لا يوجد قسم مُختار). */
  // تعديل (جديد حسب الطلب): بدل عرض كل المنتجات مباشرة، صار هناك زر
  // "عرض كل المنتجات" — الضغط عليه يُظهر المنتجات (على دفعات)، والضغط مرة ثانية يخفيها.
  html += `<div class="all-products-heading"><button type="button" class="show-all-products-btn" id="showAllProductsBtn">عرض كل المنتجات</button></div>`;
  html += `<div class="products-grid" id="allProductsGrid"></div>`;   // تُملأ عند الضغط على الزر

  productsGrid.innerHTML = html;

  productsGrid.querySelectorAll(".category-list-item").forEach(card => {
    card.addEventListener("click", () => {
      activeCategory = card.dataset.cat;
      activeSub = null; // "الكل" افتراضيًا داخل القسم
      renderShop();
      scrollToProducts();
    });
  });

  const showAllBtn = document.getElementById("showAllProductsBtn");
  const allGrid = document.getElementById("allProductsGrid");
  let allShown = false;
  showAllBtn.addEventListener("click", () => {
    if (!allShown){
      appendProductsChunked(allGrid, shuffledProducts(), true);
      showAllBtn.textContent = "إخفاء المنتجات";
    } else {
      clearChunkSentinel();
      allGrid.innerHTML = "";
      showAllBtn.textContent = "عرض كل المنتجات";
    }
    allShown = !allShown;
  });
}

/* تعديل (جديد): تُرجع نسخة "مخربطة" (مُبعثرة عشوائيًا بخوارزمية Fisher-Yates)
   من مصفوفة PRODUCTS بدل ترتيبها الأصلي (المُجمّع حسب القسم)، لتُعرض كل
   المنتجات مع بعضها بشكل عشوائي أسفل قائمة الأقسام في الشاشة الرئيسية. */
function shuffledProducts(){
  const arr = PRODUCTS.slice();
  for (let i = arr.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/* ================================================================
   عرض: منتجات قسم واحد فقط + تبويب تصفية النوع (الفرع) على نفس الشاشة
   مثال: داخل "أكواب قهوة" تظهر أزرار "الكل / بغطاء / بدون غطاء / فقط غطاء"
   وتحتها شبكة المنتجات المصفّاة مباشرة، دون أي انتقال لشاشة أخرى.
   ================================================================ */
function renderCategoryProducts(cat){
  clearChunkSentinel();
  productsGrid.className = "";

  const catProducts = PRODUCTS.filter(p => p.category === cat.id);
  const hasSubTabs = cat.subcategories && cat.subcategories.length > 1;

  let html = "";

  if (hasSubTabs){
    const tabs = [{ id: null, name: "الكل" }, ...cat.subcategories];
    html += `<div class="sub-filter-tabs">` + tabs.map(t => {
      const isActive = (activeSub === t.id) || (activeSub === null && t.id === null);
      return `<button type="button" class="sub-filter-tab${isActive ? " active" : ""}" data-sub="${esc(t.id ?? "")}">${esc(t.name)}</button>`;
    }).join("") + `</div>`;
  }

  const items = activeSub
    ? catProducts.filter(p => p.sub === activeSub)
    : catProducts;

  html += `<div class="products-grid">`;
  if (!items.length) html += `<div class="no-results">لا توجد منتجات في هذا التصنيف بعد.</div>`;
  html += `</div>`;

  productsGrid.innerHTML = html;
  if (items.length) appendProductsChunked(productsGrid.querySelector(".products-grid"), items, false);

  // تبديل التبويب يُصفّي الشبكة فورًا على نفس الشاشة (بدون تغيير الصفحة)
  productsGrid.querySelectorAll(".sub-filter-tab").forEach(tabBtn => {
    tabBtn.addEventListener("click", () => {
      activeSub = tabBtn.dataset.sub || null;
      renderCategoryProducts(cat);
    });
  });
}

/* ================================================================
   تحميل المنتجات على دفعات (بدل ما تنرسم كل المنتجات مرة وحدة)
   - أول دفعة بتظهر فورًا، والباقي بينزل لما تقرّب من آخر الصفحة
     أو لما تضغط زر "عرض المزيد".
   - غيّروا الرقم تحت لتغيير حجم الدفعة.
   ================================================================ */
const PRODUCTS_PER_BATCH = 12;
let chunkObserver = null;
let chunkSentinel = null;

function clearChunkSentinel(){
  if (chunkObserver){ chunkObserver.disconnect(); chunkObserver = null; }
  if (chunkSentinel){ chunkSentinel.remove(); chunkSentinel = null; }
}

function appendProductsChunked(gridEl, items, showCategoryTag){
  clearChunkSentinel();
  if (!gridEl) return;
  let shown = 0;

  function loadNext(){
    const slice = items.slice(shown, shown + PRODUCTS_PER_BATCH);
    if (!slice.length) return;
    shown += slice.length;
    const tmp = document.createElement("div");
    tmp.innerHTML = slice.map(p => productCardHTML(p, showCategoryTag)).join("");
    bindProductCardEvents(tmp);          // نربط الأحداث على الكروت الجديدة فقط
    while (tmp.firstChild) gridEl.appendChild(tmp.firstChild);
    if (shown >= items.length) clearChunkSentinel();
  }

  loadNext();                            // الدفعة الأولى فورًا
  if (shown >= items.length) return;

  chunkSentinel = document.createElement("button");
  chunkSentinel.type = "button";
  chunkSentinel.className = "load-more-btn";
  chunkSentinel.textContent = "عرض المزيد";
  chunkSentinel.addEventListener("click", loadNext);
  gridEl.insertAdjacentElement("afterend", chunkSentinel);

  if ("IntersectionObserver" in window){
    chunkObserver = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      loadNext();
      // لو الزر لسا ظاهر بعد الدفعة (شاشة كبيرة) نعيد المراقبة لتنزل دفعة ثانية
      if (chunkObserver && chunkSentinel){
        chunkObserver.unobserve(chunkSentinel);
        chunkObserver.observe(chunkSentinel);
      }
    }, { rootMargin: "400px 0px" });
    chunkObserver.observe(chunkSentinel);
  }
}

/* ================================================================
   عرض: بطاقة "كرت" منتج واحد — دالة مشتركة تُستخدم في كل مكان
   (منتجات القسم، ونتائج البحث) حتى لا يتكرر نفس الكود مرتين.
   ================================================================ */
function productCardHTML(p, showCategoryTag){
  // تعديل (جديد): أضفنا data-id="${esc(p.id)}" على الكرت نفسه (وليس فقط على
  // زر "إضافة") حتى نستطيع لاحقًا معرفة أي منتج تم الضغط عليه لفتح النافذة.
  return `
    <div class="product-card" data-id="${esc(p.id)}">
      <div class="product-img-wrap">
        ${p.badge ? `<span class="product-badge">${esc(p.badge)}</span>` : ""}
        <img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" decoding="async">
      </div>
      <div class="product-body">
        <span class="product-category-tag">${esc(showCategoryTag ? categoryName(p.category) + " · " + subName(p.category, p.sub) : subName(p.category, p.sub))}</span>
        <h3>${esc(p.name)}</h3>
        <div class="product-footer">
          <!-- السعر محذوف من البطاقة ويظهر فقط في نافذة التفاصيل -->
          <button class="add-cart-btn" data-id="${esc(p.id)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>
            إضافة
          </button>
        </div>
      </div>
    </div>`;
}

/* تعديل (جديد): تربط أزرار "إضافة" وفتح نافذة التفاصيل داخل أي حاوية
   تحتوي بطاقات منتجات — تُستدعى بعد إدراج أي HTML جديد فيها. */
function bindProductCardEvents(container){
  /* زر "إضافة" السريع في الكرت يضيف المنتج مباشرة بالخيار الافتراضي
     "بدون غطاء" دون فتح النافذة المنبثقة. نستخدم event.stopPropagation()
     لمنع هذا الضغط من "الصعود" إلى الكرت نفسه وفتح النافذة بنفس اللحظة. */
  container.querySelectorAll(".add-cart-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      // تعديل: تضيف الآن أول خيار من كل مجموعة (variantGroups) مُعرّف لهذا
      // المنتج تحديدًا (أو أول variant بالنظام القديم)، بدل الافتراض دائمًا
      // أن كل منتج عنده خيار اسمه "no-lid".
      const product = PRODUCTS.find(p => p.id === btn.dataset.id);
      addToCart(btn.dataset.id, product ? getDefaultVariantId(product) : "no-lid");
    });
  });

  /* الضغط في أي مكان على الكرت (الصورة أو بقية الكرت) — باستثناء زر
     "إضافة" الذي أوقف صعود الحدث أعلاه — يفتح نافذة تفاصيل المنتج. */
  container.querySelectorAll(".product-card").forEach(card => {
    card.addEventListener("click", () => openProductModal(card.dataset.id));
  });
}

/* ================================================================
   عرض: قائمة المنتجات المسطّحة (تُستخدم فقط لعرض نتائج البحث)
   ================================================================ */
function renderProductList(items, showCategoryTag){
  productsGrid.className = "products-grid";

  if (items.length === 0){
    productsGrid.innerHTML = `<div class="no-results">لم يتم العثور على منتجات. جرّب بحثًا أو قسمًا مختلفًا.</div>`;
    return;
  }

  productsGrid.innerHTML = "";
  appendProductsChunked(productsGrid, items, showCategoryTag);
}

/* ================================================================
   منطق سلة الطلبات
   ================================================================ */
/* تعديل (جديد): أصبحت الدالة تقبل معامل ثانٍ "lid" (خيار الغطاء)،
   افتراضيًا "no-lid" حتى لا نكسر أي استدعاء قديم لها في الملف.
   البحث عن سطر موجود يتم الآن بحسب (نفس المنتج + نفس خيار الغطاء)
   عبر findCartLine() — أي أن إضافة نفس المنتج مرة "بدون غطاء" ومرة
   "مع غطاء" ينتج عنها سطران منفصلان في السلة، كلٌّ بسعره الخاص. */
/* تعديل (جديد): أصبحت الدالة تقبل معامل ثالث "qty" (الكمية) بالإضافة
   لمعامل "lid"، افتراضيًا 1 حتى لا نكسر أي استدعاء قديم لها في الملف
   (مثل زر "إضافة" السريع في كرت المنتج الذي ما زال يضيف قطعة واحدة). */
function addToCart(productId, lid = "no-lid", qty = 1){
  // [أمان] السقف 1000 يطابق قيد قاعدة البيانات (order_items.qty) — الخادم يرفض أكثر منه
  const safeQty = Number.isFinite(qty) && qty >= 1 ? Math.min(Math.floor(qty), MAX_QTY) : 1;
  // [إصلاح] منتج سعره صفر (غير مسعّر بعد) لا يُضاف: الخادم سيرفضه عند الطلب أيضًا
  const prod = PRODUCTS.find(p => p.id === productId);
  if (!prod || !(getLineUnitPrice(prod, lid) > 0)){
    showToast("السعر غير محدد لهذا المنتج حاليًا — تواصل معنا عبر واتساب");
    return;
  }
  const existing = findCartLine(productId, lid);
  if (existing){
    existing.qty = Math.min(existing.qty + safeQty, MAX_QTY);
  } else {
    cart.push({ id: productId, qty: safeQty, lid });
  }
  showToast("تمت الإضافة إلى السلة");
  renderCart();
}

/* تعديل: أصبحت تحذف سطرًا محددًا بالاعتماد على (المنتج + خيار الغطاء)
   معًا وليس على معرّف المنتج وحده، حتى لا تُحذف سلة "بغطاء" عن طريق
   الخطأ عند إزالة نفس المنتج "بدون غطاء" (أو العكس). */
function removeFromCart(productId, lid){
  cart = cart.filter(item => !(item.id === productId && item.lid === lid));
  renderCart();
}

function changeQty(productId, lid, delta){
  const item = findCartLine(productId, lid);
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0){
    removeFromCart(productId, lid);
  } else {
    renderCart();
  }
}

/* تعديل (جديد): تسمح بتحديد الكمية يدويًا (كتابة رقم مباشرة في الحقل)
   بدل الاكتفاء بزري +/- فقط. أي رقم أقل من 1 أو غير صالح يُثبَّت على 1. */
function setQty(productId, lid, qty){
  const item = findCartLine(productId, lid);
  if (!item) return;
  const safeQty = Number.isFinite(qty) && qty >= 1 ? Math.floor(qty) : 1;
  item.qty = safeQty;
  renderCart();
}

function clearCart(){
  cart = [];
  // تعديل (جديد): إفراغ السلة يلغي أيضًا أي كود حسم مُطبَّق ويمسح الحقل/الرسالة
  appliedCoupon = null;
  if (couponInputEl) couponInputEl.value = "";
  if (couponMsgEl){ couponMsgEl.textContent = ""; couponMsgEl.className = "cart-coupon-msg"; }
  renderCart();
}

// المجموع الفرعي (بدون أي حسم): لكل سطر (سعر الخيار المختار × الكمية)
function getCartSubtotal(){
  return cart.reduce((sum, item) => {
    const product = PRODUCTS.find(p => p.id === item.id);
    if (!product) return sum;
    return sum + getLineUnitPrice(product, item.lid) * item.qty;
  }, 0);
}

/* ================================================================
   أكواد الحسم (Coupons) — [أمان] لم تعد مكتوبة في الكود
   ----------------------------------------------------------------
   الأكواد الآن في جدول coupons بقاعدة البيانات، ولا يستطيع الزائر قراءته.
   - المتجر يسأل الخادم: BoshiDB.validateCoupon(code, subtotal) فيجيب صالح/غير صالح.
   - عند إتمام الطلب يعيد الخادم التحقق ويحسب الحسم بنفسه (الأرقام هنا للعرض فقط).
   - لإضافة/تعديل/إيقاف كود: لوحة الإدارة (admin.html) ← الكوبونات.
   ================================================================ */
const MAX_QTY = 1000;   // نفس حد قاعدة البيانات
let appliedCoupon = null; // { code, type, value } الكود المُطبَّق حاليًا، أو null إن لم يوجد

// قيمة الحسم بالدولار عن الكود المُطبَّق حاليًا (0 إن لم يوجد كود مطبَّق)
function getDiscountAmount(){
  if (!appliedCoupon) return 0;
  const subtotal = getCartSubtotal();
  const raw = appliedCoupon.type === "percent"
    ? subtotal * (appliedCoupon.value / 100)
    : appliedCoupon.value;
  // الحسم لا يتجاوز أبدًا قيمة السلة نفسها (لا يصير الإجمالي رقمًا سالبًا)
  return Math.min(raw, subtotal);
}

// السعر الإجمالي النهائي بعد خصم قيمة الحسم (إن وُجد) من المجموع الفرعي
function getCartTotal(){
  return Math.max(getCartSubtotal() - getDiscountAmount(), 0);
}

function getCartCount(){
  return cart.reduce((sum, item) => sum + item.qty, 0);
}

/* ================================================================
   عرض: سلة الطلبات الجانبية
   ================================================================ */
function renderCart(){
  saveCart();
  cartCountEl.textContent = getCartCount();

  if (cart.length === 0){
    cartItemsEl.innerHTML = `
      <div class="cart-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>
        <p>سلتك فارغة.</p>
      </div>`;
  } else {
    cartItemsEl.innerHTML = cart.map(item => {
      const product = PRODUCTS.find(p => p.id === item.id);
      if (!product) return "";
      // سعر القطعة الفعلي لهذا السطر (حسب الخيار/الزر المختار)
      const unitPrice = getLineUnitPrice(product, item.lid);
      const lidLabel = getVariantLabel(product, item.lid);
      return `
        <div class="cart-item">
          <img src="${esc(product.image)}" alt="${esc(product.name)}" loading="lazy" decoding="async">
          <div class="cart-item-info">
            <h4>${esc(product.name)}</h4>
            <!-- تعديل: أضفنا وسم الخيار المختار بجانب السعر ليعرف المستخدم أي نسخة أضافها -->
            <div class="unit-price">${sypText(unitPrice)} للقطعة · ${esc(lidLabel)}</div>
            <!-- data-id و data-lid معًا يحددان السطر بدقة عند الضغط على أزرار الكمية/الحذف -->
            <div class="qty-controls">
              <button class="qty-btn" data-action="dec" data-id="${esc(item.id)}" data-lid="${esc(item.lid)}">−</button>
              <!-- تعديل (جديد): الكمية أصبحت حقل رقم قابل للتعديل اليدوي (كتابة مباشرة)
                   بالإضافة لزري +/- كما كانت سابقًا (كانت span غير قابلة للتعديل). -->
              <input type="number" class="qty-value qty-input" min="1" inputmode="numeric"
                     value="${item.qty}" data-id="${esc(item.id)}" data-lid="${esc(item.lid)}">
              <button class="qty-btn" data-action="inc" data-id="${esc(item.id)}" data-lid="${esc(item.lid)}">+</button>
              <span class="item-total">${sypText(unitPrice * item.qty)}</span>
              <button class="remove-item" data-action="remove" data-id="${esc(item.id)}" data-lid="${esc(item.lid)}">إزالة</button>
            </div>
          </div>
        </div>`;
    }).join("");
  }

  // تعديل (جديد): عرض المجموع الفرعي، وسطر الحسم إن كان هناك كود مُطبَّق وفعّال
  if (cart.length === 0){
    cartSummaryRowsEl.innerHTML = "";
  } else {
    const subtotal = getCartSubtotal();
    const discount = getDiscountAmount();
    let rowsHTML = `<div class="cart-summary-row"><span>المجموع الفرعي</span><span>${sypText(subtotal)}</span></div>`;
    if (appliedCoupon && discount > 0){
      rowsHTML += `<div class="cart-summary-row discount-row"><span>الحسم (${esc(appliedCoupon.code)})</span><span>-${sypText(discount)}</span></div>`;
    }
    cartSummaryRowsEl.innerHTML = rowsHTML;
  }

  cartTotalEl.textContent = sypText(getCartTotal());   // الإجمالي بالليرة فقط

  // Bind quantity/remove buttons
  // تعديل: أصبحنا نقرأ data-lid أيضًا ونمرره للدوال حتى تعمل على السطر الصحيح
  cartItemsEl.querySelectorAll("[data-action]").forEach(btn => {
    const id = btn.dataset.id;
    const lid = btn.dataset.lid;
    const action = btn.dataset.action;
    btn.addEventListener("click", () => {
      if (action === "inc") changeQty(id, lid, 1);
      if (action === "dec") changeQty(id, lid, -1);
      if (action === "remove") removeFromCart(id, lid);
    });
  });

  // تعديل (جديد): ربط حقل الكمية القابل للتعديل يدويًا — يُطبَّق عند
  // الخروج من الحقل أو الضغط على Enter (change) بعد كتابة رقم جديد.
  cartItemsEl.querySelectorAll(".qty-input").forEach(input => {
    input.addEventListener("change", () => {
      setQty(input.dataset.id, input.dataset.lid, parseInt(input.value, 10));
    });
  });
}

/* ================================================================
   فتح/إغلاق سلة الطلبات
   ================================================================ */
function openCart(){
  cartDrawer.classList.add("show");
  overlay.classList.add("show");
}
function closeCartDrawer(){
  cartDrawer.classList.remove("show");
  overlay.classList.remove("show");
}

document.getElementById("cartToggleBtn").addEventListener("click", openCart);
document.getElementById("closeCart").addEventListener("click", closeCartDrawer);
overlay.addEventListener("click", () => {
  closeCartDrawer();
  closeCheckout();
});
document.getElementById("clearCartBtn").addEventListener("click", clearCart);

/* ================================================================
   تعديل (جديد): تطبيق كود الحسم
   ================================================================ */
let couponFails = 0, couponLockUntil = 0;   // حماية بسيطة من تخمين الأكواد من نفس المتصفح
function setCouponMsg(text, kind){
  couponMsgEl.textContent = text;
  couponMsgEl.className = "cart-coupon-msg" + (kind ? " " + kind : "");
}
async function applyCoupon(){
  const code = couponInputEl.value.trim().toUpperCase();

  if (!code){
    appliedCoupon = null;
    setCouponMsg("", "");
    renderCart();
    return;
  }
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)){ setCouponMsg("كود الحسم غير صحيح.", "error"); return; }
  if (Date.now() < couponLockUntil){
    setCouponMsg("محاولات كثيرة، انتظر نصف دقيقة ثم أعد المحاولة.", "error");
    return;
  }
  if (applyCouponBtnEl.disabled) return;
  applyCouponBtnEl.disabled = true;
  try {
    const r = await window.BoshiDB.validateCoupon(code, getCartSubtotal());
    if (!r || !r.valid){
      appliedCoupon = null;
      if (++couponFails >= 5){ couponLockUntil = Date.now() + 30000; couponFails = 0; }
      const reasons = {
        expired: "كود الحسم منتهي الصلاحية.",
        exhausted: "تم استهلاك هذا الكود بالكامل.",
        min_subtotal: "قيمة السلة أقل من الحد الأدنى لاستخدام هذا الكود."
      };
      setCouponMsg(reasons[r && r.reason] || "كود الحسم غير صحيح.", "error");
    } else {
      couponFails = 0;
      appliedCoupon = { code: r.code, type: r.kind, value: Number(r.value) };
      const valueLabel = r.kind === "percent" ? `${Number(r.value)}%` : sypText(Number(r.value));
      setCouponMsg(`تم تطبيق كود الحسم بنجاح — خصم ${valueLabel}.`, "success");
    }
  } catch (err) {
    appliedCoupon = null;
    setCouponMsg("تعذّر التحقق من الكود الآن، حاول لاحقًا.", "error");
  } finally {
    applyCouponBtnEl.disabled = false;
    renderCart();
  }
}

applyCouponBtnEl.addEventListener("click", applyCoupon);
// الضغط على Enter داخل حقل الكود يطبّقه مباشرة دون الحاجة للضغط على الزر
couponInputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter"){
    e.preventDefault();
    applyCoupon();
  }
});

/* ================================================================
   نافذة تفاصيل المنتج (Product Modal)
   ================================================================
   الفكرة العامة للربط (بعد تعديل "المجموعات القابلة للدمج"):
   1) openProductModal(productId) تُستدعى عند الضغط على أي كرت منتج.
      تبحث عن المنتج داخل PRODUCTS، تجلب "مجموعات" أزراره عبر
      getVariantGroups() (مجموعة واحدة للمنتجات القديمة، أو أكثر
      للمنتجات التي تستخدم variantGroups)، تبني الأزرار ديناميكيًا لكل
      مجموعة على حدة (renderModalVariantOptions)، تختار أول زر بكل
      مجموعة كخيار افتراضي، وتملأ الصورة/العنوان/الوصف/السعر بناءً عليه.
   2) الاختيار الحالي لكل مجموعات المنتج مخزّن بمتغيّر واحد اسمه
      currentSelection على شكل {groupId: optionId, ...} — كل مجموعة
      تحتفظ باختيارها الخاص بشكل مستقل عن باقي المجموعات، وبالتالي
      يقدر العميل يجمع زرًا من كل مجموعة بنفس الوقت (بدون غطاء + مقاس
      4 + قطعة مفردة مثلًا). عند الضغط على أي زر (عبر تفويض الحدث
      delegation على lidOptionCards) يتم استدعاء
      selectModalVariant(groupId, optionId) التي تحدّث اختيار تلك
      المجموعة فقط (بقية المجموعات تبقى كما هي)، ثم تُبدّل صورة المنتج
      المكبّرة لصورة هذا الزر تحديدًا (إن حُدّدت له صورة)، وتحدّث السعر
      المعروض أعلى النافذة حسب مجموع كل الاختيارات الحالية (أو حسب
      أزرار override إن وُجدت — راجع الشرح فوق getVariantGroups()).
   3) زر "إضافة إلى السلة" داخل النافذة يقرأ المنتج الحالي
      (currentModalProductId) ويبني معرّفًا مركّبًا واحدًا من كل
      اختيارات currentSelection عبر buildVariantId()، يطبعه بالكونسول،
      ثم يضيفه فعليًا للسلة عبر addToCart(id, lid) بحيث يظهر السطر
      لاحقًا في السلة الجانبية وملخص الطلب ورسالة واتساب بنفس السعر
      والاسم المحسوبين لهذا المزيج بالذات (راجع getLineUnitPrice()
      وgetVariantLabel() بالأعلى).
   ================================================================ */

// {groupId: optionId} — الاختيار الحالي بكل مجموعة داخل النافذة المفتوحة.
// حلّت محل المتغيّر القديم currentLidSelection (كان نصًا واحدًا بس).
let currentSelection = {};

// يبني أزرار الخيارات لكل "مجموعات" منتج معيّن داخل حاوية lidOptionCards.
// كل مجموعة تُعرض كـ"بلوك" مستقل بعنوانها الخاص (إن كان هناك أكثر من
// مجموعة واحدة فقط)، وصف أزرار بداخله بنفس شكل الأزرار القديم تمامًا.
/* ★ جديد: لا يُعرض سعر على أزرار أي مجموعة (مقاس، حجم، سعة، لون، غطاء...)
   إلا مجموعة "الكمية" (دزينة/طرد/قطعة) التي يبقى سعرها ظاهراً. السعر الكامل
   يظهر دائماً أعلى النافذة ويتغيّر عند الاختيار.
   - لإظهار السعر على أزرار مجموعة معيّنة أضف لها "showPrice": true.
   - لإخفائه عن مجموعة الكمية أضف لها "hidePrice": true. */
function shouldHideGroupPrices(g){
  if (g.showPrice === true) return false;
  if (g.hidePrice === true) return true;
  const isQuantity = g.id === "packaging" || /الكمية/.test(g.name || "");
  return !isQuantity;
}

function renderModalVariantOptions(product, groups, selection){
  const multiGroup = groups.length > 1;

  lidOptionCards.innerHTML = groups.map(g => `
    <div class="variant-group-block" data-group="${esc(g.id)}">
      ${multiGroup ? `<div class="variant-group-title">${esc(g.name)}</div>` : ""}
      <div class="lid-option-cards">
        ${g.options.map(o => `
          <button type="button" class="lid-option-card" data-group="${esc(g.id)}" data-option="${esc(o.id)}">
            <span class="lid-card-check">✓</span>
            <span class="lid-card-name">${esc(o.name)}</span>
            ${shouldHideGroupPrices(g) ? "" : (o.oldPrice > 0
              ? `<span class="lid-card-price-row">${sypLineHTML(Number(o.oldPrice), "lid-card-old")}${sypLineHTML(getOptionPrice(o, selection), "lid-card-price")}</span>`
              : sypLineHTML(getOptionPrice(o, selection), "lid-card-price"))}
          </button>
        `).join("")}
      </div>
    </div>
  `).join("");

  // تحديد الزر المختار حاليًا (بصريًا) بكل مجموعة حسب selection المُمرَّرة
  groups.forEach(g => {
    const card = lidOptionCards.querySelector(`.lid-option-card[data-group="${CSS.escape(g.id)}"][data-option="${CSS.escape(String(selection[g.id]))}"]`);
    if (card) card.classList.add("selected");
  });
}

function openProductModal(productId){
  const product = PRODUCTS.find(p => p.id === productId);
  if (!product) return;

  currentModalProductId = productId;

  const groups = getVariantGroups(product);
  // الاختيار الافتراضي: أول زر بكل مجموعة (بنفس منطق getDefaultVariantId)
  currentSelection = {};
  groups.forEach(g => { currentSelection[g.id] = g.options[0].id; });
  const defaultOption = groups[0].options[0];

  // تعبئة الصورة المكبّرة، العنوان، والوصف التفصيلي حسب الخيار الافتراضي (أول زر بأول مجموعة)
  productModalImg.src = defaultOption.image;
  productModalImg.alt = product.name;
  productModalTitle.textContent = product.name;
  // بعض المنتجات وصفها فارغ في مصفوفة PRODUCTS؛ نعرض نصًا بديلًا عندها
  productModalDesc.textContent = product.desc && product.desc.trim() !== ""
    ? product.desc
    : "لا يوجد وصف تفصيلي لهذا المنتج حاليًا.";

  // تعديل (جديد): إعادة ضبط الكمية على 1 في كل مرة تُفتح فيها النافذة
  currentModalQty = 1;
  modalQtyInput.value = 1;

  // ← إخفاء/إظهار حاوية الأزرار بالكامل: تظهر فقط إذا كان للمنتج أكثر
  // من خيار واحد بمجموعة واحدة (منتج بخيار واحد بس لا داعي لعرض أي
  // أزرار اختيار له). منتج بأكثر من مجموعة تظهر أزراره دائمًا حتى لو
  // كانت كل مجموعة بها خيار واحد فقط (نادر، لكن أوضح للعميل).
  const showLidOption = groups.length > 1 || groups[0].options.length > 1;
  lidOptionGroup.style.display = showLidOption ? "" : "none";
  // كلاس "multi-group" يُخفي عنوان "اختر النوع" العام (نعتمد بدلًا منه
  // على عنوان كل مجموعة على حدة — راجع CSS الخاص بـ .variant-group-title)
  lidOptionGroup.classList.toggle("multi-group", groups.length > 1);

  // بناء الأزرار ديناميكيًا (بلوك لكل مجموعة، وزر لكل خيار بداخلها)
  renderModalVariantOptions(product, groups, currentSelection);

  // تحديث السعر المعروض أعلى النافذة بناءً على الاختيار الافتراضي
  updateModalPrice();

  // ← التحكم بالخلفية الغامقة (Overlay) لهذا المنتج تحديدًا.
  // إذا كان product.overlay === false نخفي الخلفية الغامقة لهذا المنتج فقط
  // (عبر كلاس "no-overlay")، وإلا (true أو الحقل غير موجود) تبقى ظاهرة كالمعتاد.
  productModal.classList.toggle("no-overlay", product.overlay === false);

  productModal.classList.add("show");
}

function closeProductModal(){
  productModal.classList.remove("show");
  currentModalProductId = null;
}

// تُعاد حسابها كل مرة يتغيّر فيها أي اختيار داخل أي مجموعة بالنافذة.
// تحسب السعر عبر buildVariantId() + getLineUnitPrice() (تجمع كل
// المجموعات، أو تعتمد على أزرار override فقط إن وُجدت — راجع الشرح
// الكامل فوق تعريف getVariantGroups() بالأعلى)، وتُظهر/تُخفي الرسالة
// التوضيحية الصغيرة عند اختيار زر "سعر ثابت" (override).
function updateModalPrice(){
  const product = PRODUCTS.find(p => p.id === currentModalProductId);
  if (!product) return;

  const groups = getVariantGroups(product);
  const variantId = buildVariantId(groups, currentSelection);
  const price = getLineUnitPrice(product, variantId);
  // [إصلاح] السعر 0 = غير مسعّر: نعرض "عند الطلب" ونعطّل زر الإضافة بدل عرض "0 ل.س"
  const unpriced = !(price > 0);
  productModalPrice.innerHTML = unpriced
    ? `<span class="modal-price-syp">السعر عند الطلب — تواصل معنا</span>`
    : (sypRate > 0 ? `<span class="modal-price-syp"><small>السعر:</small> <bdi>${formatSyp(price)}</bdi></span>` : "");
  productModalAddBtn.disabled = unpriced;

  // رسالة "هذا السعر ثابت..." تظهر فقط لو المنتج فيه أكثر من مجموعة
  // وكان أحد الأزرار المختارة حاليًا من نوع override:true
  if (groups.length > 1 && hasOverrideSelected(product, variantId)){
    variantOverrideNote.textContent = "هذا السعر ثابت لهذا الخيار، بغض النظر عن بقية الأزرار المختارة أعلاه.";
    variantOverrideNote.classList.add("show");
  } else {
    variantOverrideNote.classList.remove("show");
  }
}

// عند الضغط على أي زر: يحدّث اختيار مجموعته فقط (بقية المجموعات تبقى
// كما هي)، يُبدّل صورة المنتج المكبّرة لصورة هذا الزر تحديدًا (إن وُجدت)،
// ويعيد حساب السعر النهائي حسب كل الاختيارات الحالية مجتمعة.
function selectModalVariant(groupId, optionId){
  currentSelection[groupId] = optionId;

  // تحديث تمييز الزر المختار بصريًا — داخل نفس المجموعة (data-group) فقط،
  // حتى لا يتأثر اختيار بقية المجموعات الظاهرة بنفس النافذة.
  lidOptionCards.querySelectorAll(`.lid-option-card[data-group="${groupId}"]`).forEach(card => {
    card.classList.toggle("selected", card.dataset.option === optionId);
  });

  const product = PRODUCTS.find(p => p.id === currentModalProductId);
  if (product){
    const groups = getVariantGroups(product);
    const clickedGroup = groups.find(g => g.id === groupId);
    const clickedOption = clickedGroup && clickedGroup.options.find(o => o.id === optionId);
    if (clickedOption && clickedOption.image){
      productModalImg.src = clickedOption.image;
      productModalImg.alt = product.name;
    }
    // ★ جديد: إن كان لأي زر سعر يعتمد على اختيار آخر (priceBy) نعيد رسم
    // الأزرار ليتحدّث السعر المكتوب عليها حسب المقاس المختار الآن.
    if (groups.some(g => g.options.some(o => o.priceBy))){
      renderModalVariantOptions(product, groups, currentSelection);
    }
  }

  updateModalPrice();
}

// تعديل (جديد): تفويض حدث واحد (Event Delegation) على حاوية الأزرار بدل
// ربط حدث بكل زر على حدة — ضروري لأن الأزرار نفسها تُعاد بناؤها في كل
// مرة يُفتح فيها منتج مختلف (renderModalVariantOptions).
lidOptionCards.addEventListener("click", (e) => {
  const card = e.target.closest(".lid-option-card");
  if (!card) return;
  selectModalVariant(card.dataset.group, card.dataset.option);
});

// تعديل (جديد): تحديد الكمية داخل نافذة المنتج — زر "+"/"−" يزيد/ينقص
// واحدة واحدة، وحقل الرقم يقبل كتابة أي رقم مباشرة (كلاهما يُحدّثان نفس المتغيّر).
function setModalQty(qty){
  const safeQty = Number.isFinite(qty) && qty >= 1 ? Math.min(Math.floor(qty), MAX_QTY) : 1;
  currentModalQty = safeQty;
  modalQtyInput.value = safeQty;
}
modalQtyInc.addEventListener("click", () => setModalQty(currentModalQty + 1));
modalQtyDec.addEventListener("click", () => setModalQty(currentModalQty - 1));
modalQtyInput.addEventListener("change", () => setModalQty(parseInt(modalQtyInput.value, 10)));

// زر إغلاق (X)
document.getElementById("productModalClose").addEventListener("click", closeProductModal);
// الضغط خارج الصندوق (على الخلفية المعتمة الخاصة بهذه النافذة) يغلقها أيضًا
document.getElementById("productModalBackdrop").addEventListener("click", closeProductModal);

// زر "إضافة إلى السلة" داخل النافذة
productModalAddBtn.addEventListener("click", () => {
  if (!currentModalProductId) return;
  const product = PRODUCTS.find(p => p.id === currentModalProductId);
  // تعديل: يبني معرّفًا مركّبًا واحدًا يجمع اختيار كل المجموعات الحالية
  // (currentSelection) بدل الاعتماد على متغيّر نصي واحد كالسابق.
  const groups = getVariantGroups(product);
  const selectedLid = buildVariantId(groups, currentSelection);
  const finalPrice = getLineUnitPrice(product, selectedLid);

  // طباعة البيانات المجمّعة في الكونسول كما هو مطلوب
  console.log("إضافة إلى السلة:", {
    id: product.id,
    name: product.name,
    lid: selectedLid,
    qty: currentModalQty,
    unitPrice: finalPrice
  });

  // الإضافة الفعلية لسلة الطلبات (تظهر في السلة الجانبية وباقي مراحل الطلب)
  // تعديل (جديد): تُضاف الآن بالكمية المحددة داخل النافذة (currentModalQty) بدل 1 دائمًا
  addToCart(product.id, selectedLid, currentModalQty);

  closeProductModal();
});

/* ================================================================
   TOAST
   ================================================================ */
let toastTimer;
function showToast(msg){
  toastMsg.textContent = msg;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
}

/* ================================================================
   البحث
   ================================================================ */
document.getElementById("searchInput").addEventListener("input", (e) => {
  searchQuery = e.target.value;
  renderShop();
});

/* ================================================================
   قائمة الجوال (تعديل: أُعيدت كتابة هذا الجزء بالكامل)
   — الكود القديم كان فقط يبدّل كلاس "mobile-show" على mainNav وهذا
   الكلاس لم يكن له أي تأثير CSS أصلًا، فلم تكن القائمة تعمل.
   الآن الزر يفتح/يغلق اللوحة الجانبية mobileMenuDrawer + الخلفية المعتمة.
   ================================================================ */
const mobileMenuDrawer   = document.getElementById("mobileMenuDrawer");
const mobileMenuOverlay  = document.getElementById("mobileMenuOverlay");
const mobileMenuToggle   = document.getElementById("menuToggle");
const mobileMenuClose    = document.getElementById("mobileMenuClose");
const mobileMenuCatsBox  = document.getElementById("mobileMenuCategories");

function openMobileMenu(){
  mobileMenuDrawer.classList.add("open");
  mobileMenuOverlay.classList.add("open");
  document.body.style.overflow = "hidden"; // يمنع التمرير خلف القائمة أثناء فتحها
}
function closeMobileMenu(){
  mobileMenuDrawer.classList.remove("open");
  mobileMenuOverlay.classList.remove("open");
  document.body.style.overflow = "";
}

mobileMenuToggle.addEventListener("click", openMobileMenu);
mobileMenuClose.addEventListener("click", closeMobileMenu);
mobileMenuOverlay.addEventListener("click", closeMobileMenu);

// أي رابط ثابت داخل القائمة (الرئيسية/المتجر/تواصل معنا) يغلق القائمة بعد الضغط عليه
document.querySelectorAll(".mobile-menu-link[data-close-menu]").forEach(link => {
  link.addEventListener("click", closeMobileMenu);
});

/* تعديل: بناء قائمة الأقسام الرئيسية داخل القائمة الجانبية تلقائيًا من
   نفس مصفوفة CATEGORIES. الضغط على قسم يفتح المتجر على منتجات هذا
   القسم مباشرة (مثل الضغط على القسم من الشاشة الرئيسية للمتجر). */
function buildMobileMenuCategories(){
  mobileMenuCatsBox.innerHTML = CATEGORIES.map(cat =>
    `<button type="button" class="mobile-menu-cat-btn" data-cat="${esc(cat.id)}">${esc(cat.name)}</button>`
  ).join("");

  mobileMenuCatsBox.querySelectorAll(".mobile-menu-cat-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      activeCategory = btn.dataset.cat;
      activeSub = null;
      searchQuery = "";
      document.getElementById("searchInput").value = "";
      renderShop();
      closeMobileMenu();
      /* تعديل (إصلاح "لا يتحرك الموقع" + إصلاح القفز للفوتر):
         سابقًا كنا نستدعي scrollIntoView مباشرة بعد closeMobileMenu() في نفس
         اللحظة، فيتصادم ذلك مع إزالة overflow:hidden عن body وتحريك القائمة
         بالانتقال (transition) نفس اللحظة — فيتجاهل المتصفح حركة التمرير.
         الحل: ننتظر حتى تنتهي حركة إغلاق القائمة (320ms) ثم نستخدم دالة
         scrollToProducts() الموحّدة (نفس الدالة المستخدمة بكل أزرار الأقسام). */
      setTimeout(scrollToProducts, 320);
    });
  });
}
buildMobileMenuCategories();

// [إصلاح] قائمة "الفئات" في الفوتر كانت نصوصًا ثابتة لا تطابق الفئات الفعلية
function buildFooterCategories(){
  const ul = document.getElementById("footerCategories");
  if (!ul) return;
  ul.innerHTML = CATEGORIES.map(c =>
    `<li><a href="#products" data-cat="${esc(c.id)}">${esc(c.name)}</a></li>`).join("");
  ul.querySelectorAll("a").forEach(a => a.addEventListener("click", () => {
    activeCategory = a.dataset.cat; activeSub = null; searchQuery = "";
    const si = document.getElementById("searchInput"); if (si) si.value = "";
    renderShop();
    setTimeout(scrollToProducts, 50);
  }));
}
buildFooterCategories();

/* ================================================================
   نافذة إتمام الطلب
   ================================================================ */
function openCheckout(){
  if (cart.length === 0){
    showToast("سلتك فارغة");
    return;
  }
  renderCheckoutSummary();
  checkoutModal.classList.add("show");
  overlay.classList.add("show");
}
function closeCheckout(){
  checkoutModal.classList.remove("show");
  overlay.classList.remove("show");
}

document.getElementById("checkoutBtn").addEventListener("click", () => {
  closeCartDrawer();
  openCheckout();
});
document.getElementById("cancelCheckout").addEventListener("click", closeCheckout);
document.getElementById("checkoutBackdrop").addEventListener("click", closeCheckout);

function renderCheckoutSummary(){
  // تعديل: يعرض الآن اسم الخيار/الزر المختار لكل سطر ويحسب السعر عبر getLineUnitPrice()
  const lines = cart.map(item => {
    const product = PRODUCTS.find(p => p.id === item.id);
    const unitPrice = getLineUnitPrice(product, item.lid);
    const lidLabel = getVariantLabel(product, item.lid);
    return `${esc(product.name)} (${esc(lidLabel)}) × ${item.qty} — ${sypText(unitPrice * item.qty)}`;
  });

  // تعديل (جديد): إظهار سطر المجموع الفرعي وسطر الحسم (إن وُجد كود مُطبَّق وفعّال) قبل الإجمالي النهائي
  const subtotal = getCartSubtotal();
  const discount = getDiscountAmount();
  let totalsHTML = "";
  if (appliedCoupon && discount > 0){
    totalsHTML += `المجموع الفرعي: ${sypText(subtotal)}<br>`;
    totalsHTML += `الحسم (${esc(appliedCoupon.code)}): -${sypText(discount)}<br>`;
  }
  totalsHTML += `<strong>الإجمالي: ${sypText(getCartTotal())}</strong>`;

  checkoutSummary.innerHTML = `
    <strong>ملخص الطلب</strong><br>
    ${lines.join("<br>")}<br><br>
    ${totalsHTML}
  `;
}

/* ================================================================
   إرسال نموذج إتمام الطلب ← فتح واتساب
   ================================================================ */
/* ================================================================
   إرسال الطلب
   ----------------------------------------------------------------
   1) نفتح تبويب واتساب فورًا (قبل أي await) كي لا يحجبه المتصفح كنافذة منبثقة.
   2) نرسل الطلب لقاعدة البيانات عبر create_order: الخادم يعيد حساب الأسعار والحسم
      ويرد برقم الطلب والمجاميع الحقيقية. أي سعر يُرسَل من المتصفح يُتجاهل تمامًا.
   3) رسالة واتساب تُبنى من أرقام الخادم (وليس من حسابات المتصفح).
   4) إن تعذّر الاتصال بالخادم (شبكة/مهلة) نكمل عبر واتساب كخطة بديلة ونكتب في
      الرسالة أن الطلب "غير مسجّل بالنظام" كي ينتبه صاحب المتجر.
   ================================================================ */
const ORDER_COOLDOWN_MS = 15000;   // أقل فاصل بين طلبين من نفس المتصفح
let orderSubmitting = false;

function orderErrorMessage(err){
  const map = {
    RATE_LIMITED: "عدد الطلبات كبير خلال وقت قصير. حاول بعد عدة دقائق.",
    INVALID_NAME: "الرجاء إدخال اسم صحيح (حرفان على الأقل).",
    INVALID_PHONE: "رقم الهاتف غير صحيح.",
    INVALID_ADDRESS: "عنوان التوصيل قصير جدًا.",
    INVALID_NOTES: "الملاحظات طويلة جدًا (500 حرف كحد أقصى).",
    INVALID_ITEMS: "السلة فارغة أو غير صالحة.",
    INVALID_QTY: "الكمية غير صالحة (من 1 إلى 1000).",
    PRODUCT_UNAVAILABLE: "أحد المنتجات لم يعد متوفرًا. حدّث الصفحة وأعد المحاولة.",
    PRICE_NOT_SET: "السعر غير محدد للمنتج «" + (err.arg || "") + "» — تواصل معنا لمعرفة السعر.",
    COUPON_INVALID: "كود الحسم غير صحيح.",
    COUPON_EXPIRED: "كود الحسم منتهي الصلاحية.",
    COUPON_EXHAUSTED: "تم استهلاك كود الحسم بالكامل.",
    COUPON_MIN_SUBTOTAL: "قيمة السلة أقل من الحد الأدنى لكود الحسم.",
    ORDER_REJECTED: "تعذّر إرسال الطلب."
  };
  return map[err.code] || "تعذّر إرسال الطلب، حاول مرة أخرى.";
}

document.getElementById("checkoutForm").addEventListener("submit", async function(e){
  e.preventDefault();
  if (orderSubmitting) return;                       // يمنع الضغط المزدوج
  const form = e.currentTarget;
  const submitBtn = form.querySelector('button[type="submit"]');

  const name = document.getElementById("custName").value.trim();
  const phone = document.getElementById("custPhone").value.trim();
  const address = document.getElementById("custAddress").value.trim();
  const notes = document.getElementById("custNotes").value.trim();
  const honeypot = (document.getElementById("custWebsite") || {}).value || "";   // حقل فخ للبوتات

  // تحقق سريع في المتصفح (الخادم يعيد نفس التحقق ولا يثق بهذا)
  if (name.length < 2 || name.length > 100){ showToast("الرجاء إدخال اسمك الكامل"); return; }
  if (!/^[0-9+()\s-]{7,20}$/.test(phone)){ showToast("رقم الهاتف غير صحيح (أرقام فقط)"); return; }
  if (address.length < 5 || address.length > 300){ showToast("الرجاء كتابة عنوان التوصيل بوضوح"); return; }
  if (notes.length > 500){ showToast("الملاحظات طويلة جدًا"); return; }

  const lines = cart.filter(item => PRODUCTS.some(p => p.id === item.id));
  if (!lines.length){ showToast("سلتك فارغة"); return; }

  let last = 0;
  try { last = Number(localStorage.getItem("boshi_last_order") || 0); } catch (e2) {}
  if (Date.now() - last < ORDER_COOLDOWN_MS){ showToast("انتظر لحظات قبل إرسال طلب جديد"); return; }

  orderSubmitting = true;
  if (submitBtn) submitBtn.disabled = true;
  const waWin = window.open("", "_blank");           // (1) قبل أي await

  // ما نرسله للخادم: معرّفات واختيارات وكميات فقط — بلا أسعار
  const items = lines.map(item => {
    const product = PRODUCTS.find(p => p.id === item.id);
    return {
      id: item.id,
      qty: Math.min(MAX_QTY, Math.max(1, Math.floor(item.qty) || 1)),
      selection: parseVariantId(getVariantGroups(product), item.lid)
    };
  });

  let res = null;
  try {
    res = await window.BoshiDB.createOrder({
      customer: { name, phone, address, notes },
      items,
      coupon: appliedCoupon ? appliedCoupon.code : "",
      website: honeypot
    });
  } catch (err) {
    if (err && err.code){                             // الخادم رفض الطلب لسبب محدد
      if (waWin) waWin.close();
      showToast(orderErrorMessage(err));
      orderSubmitting = false;
      if (submitBtn) submitBtn.disabled = false;
      return;
    }
    console.warn("create_order unreachable, falling back to WhatsApp only", err);
    res = null;                                       // (4) خطة بديلة
  }

  // ---- بناء رسالة واتساب ----
  const recorded = !!res;
  const rate = recorded && res.syp_rate > 0 ? res.syp_rate : sypRate;
  const fmt = usd => rate > 0 ? Math.round(usd * rate).toLocaleString("en-US") + " ل.س" : "$" + Number(usd).toFixed(2);
  const rows = recorded ? res.lines : lines.map(item => {
    const product = PRODUCTS.find(p => p.id === item.id);
    return { name: product.name, variant: getVariantLabel(product, item.lid), qty: item.qty,
             unit_usd: getLineUnitPrice(product, item.lid) };
  });
  const subtotal = recorded ? res.subtotal_usd : getCartSubtotal();
  const discount = recorded ? res.discount_usd : getDiscountAmount();
  const total    = recorded ? res.total_usd    : getCartTotal();
  const couponCode = recorded ? res.coupon : (appliedCoupon && discount > 0 ? appliedCoupon.code : "");

  let message = `*طلب جديد — بوشي*\n`;
  message += recorded ? `*رقم الطلب:* #${res.order_no}\n\n` : `⚠️ (لم يُسجَّل في النظام — تحقق من الأسعار)\n\n`;
  message += `*اسم العميل:* ${name}\n`;
  message += `*رقم الهاتف:* ${phone}\n`;
  message += `*عنوان التوصيل:* ${address}\n`;
  if (notes) message += `*ملاحظات:* ${notes}\n`;
  message += `\n*تفاصيل الطلب:*\n` + rows.map(r =>
    `- ${r.name} (${r.variant}) x${r.qty} = ${fmt(r.unit_usd * r.qty)}`).join("\n") + `\n\n`;
  if (couponCode && discount > 0){
    message += `*المجموع الفرعي:* ${fmt(subtotal)}\n`;
    message += `*الحسم (${couponCode}):* -${fmt(discount)}\n`;
  }
  message += `*الإجمالي: ${fmt(total)}*`;
  if (rate > 0) message += `\n(سعر الصرف ${Number(rate).toLocaleString("en-US")})`;

  const whatsappUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
  if (waWin) waWin.location.href = whatsappUrl; else window.location.href = whatsappUrl;

  try { localStorage.setItem("boshi_last_order", String(Date.now())); } catch (e3) {}
  orderSubmitting = false;
  if (submitBtn) submitBtn.disabled = false;

  closeCheckout();
  clearCart();
  form.reset();
  showToast(recorded ? "تم تسجيل طلبك رقم #" + res.order_no : "تم إرسال الطلب عبر واتساب!");
});

/* ================================================================
   التهيئة الأولية
   ================================================================ */

renderShop();
renderCart();

/* ================================================================
   صفحة الترحيب المؤقتة (Splash Screen)
   ================================================================ */
// مدة ظهور صفحة الترحيب بالميلي ثانية: 2000 = ثانيتان. غيّر الرقم لتغيير المدة.
const SPLASH_DURATION = 2000;
// كان ينتظر حدث "load" يعني تحميل كل الصور — هلق يبدأ العدّ مباشرة بعد ما الصفحة تنرسم.
setTimeout(() => {
  const splash = document.getElementById("splashScreen");
  if (splash){
    splash.classList.add("splash-hide");
    document.body.classList.remove("splash-active");
    setTimeout(() => splash.remove(), 700);
  }
}, SPLASH_DURATION);

// ===== صورة شام كاش: غيّر المسار هون على كيفك =====
const SHAM_CASH_IMAGE = "2002.jpg";
(function(){
  const btn=document.getElementById("shamCashBtn"),
        modal=document.getElementById("shamModal"),
        img=document.getElementById("shamImg"),
        miss=document.getElementById("shamMissing");
  function open(){
    miss.style.display="none"; img.style.display="block";
    img.onerror=function(){ img.style.display="none"; miss.style.display="block"; };
    img.src=SHAM_CASH_IMAGE;
    modal.classList.add("open");
  }
  function close(){ modal.classList.remove("open"); }
  btn.addEventListener("click",open);
  document.getElementById("shamClose").addEventListener("click",close);
  modal.addEventListener("click",function(e){ if(e.target===modal) close(); });
  document.addEventListener("keydown",function(e){ if(e.key==="Escape") close(); });
})();

/* [أمان] لوحة "#admin" القديمة حُذفت: كانت مفتوحة لأي زائر. الإدارة الآن في
   admin.html وتتطلب تسجيل دخول (Supabase Auth) + صلاحية في جدول admins. */


/* ================================================================
   شريط صور المنتجات (جديد) — فوق قسم المتجر
   - يعرض صور منتجات عشوائية من مصفوفة PRODUCTS ويتحرك تلقائيًا بشكل لا نهائي.
   - يتوقف عند لمس/سحب الشريط أو المرور عليه بالماوس، ويمكن سحبه يدويًا.
   - الضغط على أي صورة يفتح نافذة المنتج عبر openProductModal(id).
   للتعديل:
     STRIP_COUNT → عدد المنتجات بالشريط
     STRIP_SPEED → سرعة الحركة (بكسل لكل إطار؛ 0.5 بطيء، 1 متوسط)
   ================================================================ */
(function buildProductsStrip(){
  const STRIP_COUNT = 20;
  const STRIP_SPEED = 0.6;

  const strip = document.getElementById("productsStrip");
  const track = document.getElementById("productsStripTrack");
  if (!strip || !track) return;

  const pool = PRODUCTS.filter(p => p.image).slice();
  for (let i = pool.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const items = pool.slice(0, STRIP_COUNT);
  if (!items.length){ document.getElementById("productsStripSection").style.display = "none"; return; }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const html = items.map(p =>
    `<button type="button" class="strip-item" data-id="${esc(p.id)}" aria-label="${esc(p.name)}">
       <img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" draggable="false">
       <span>${esc(p.name)}</span>
     </button>`).join("");
  // نكرّر المجموعة مرتين ليصير التكرار اللانهائي سلسًا
  track.innerHTML = html + html;
  // صورة مفقودة ← نزيل بطاقتها (كان onerror مضمّنًا في الـHTML؛ نمنعه عبر CSP لذا صار مستمعًا)
  track.querySelectorAll("img").forEach(img => img.addEventListener("error", () => {
    const it = img.closest(".strip-item"); if (it) it.remove();
  }, { once: true }));

  let paused = false, pos = 0, resumeTimer = null;
  function halfWidth(){ return track.scrollWidth / 2; }
  function tick(){
    if (!paused){
      pos += STRIP_SPEED;
      const half = halfWidth();
      if (half > 0 && pos >= half) pos -= half;
      strip.scrollLeft = pos;
    }
    requestAnimationFrame(tick);
  }
  function pauseNow(){ paused = true; clearTimeout(resumeTimer); }
  function resumeLater(ms){
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => { pos = strip.scrollLeft; paused = false; }, ms);
  }

  strip.addEventListener("mouseenter", pauseNow);
  strip.addEventListener("mouseleave", () => resumeLater(300));
  strip.addEventListener("touchstart", pauseNow, { passive:true });
  strip.addEventListener("touchend",   () => resumeLater(1800), { passive:true });
  strip.addEventListener("wheel",      () => { pauseNow(); resumeLater(1800); }, { passive:true });

  strip.addEventListener("scroll", () => {
    if (paused){
      const half = halfWidth();
      if (strip.scrollLeft >= half) strip.scrollLeft -= half;
      else if (strip.scrollLeft <= 0) strip.scrollLeft += half;
      pos = strip.scrollLeft;
    }
  }, { passive:true });

  // السحب بالماوس + التفريق بين السحب والنقر
  let down = false, startX = 0, startScroll = 0, moved = false;
  strip.addEventListener("mousedown", e => {
    down = true; moved = false; startX = e.clientX; startScroll = strip.scrollLeft;
    strip.classList.add("dragging");
  });
  window.addEventListener("mousemove", e => {
    if (!down) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 5) moved = true;
    strip.scrollLeft = startScroll - dx;
  });
  window.addEventListener("mouseup", () => { down = false; strip.classList.remove("dragging"); });

  // الضغط على صورة = فتح المنتج
  strip.addEventListener("click", e => {
    if (moved){ moved = false; return; }
    const btn = e.target.closest(".strip-item");
    if (!btn) return;
    openProductModal(btn.dataset.id);
  });

  if (document.readyState === "complete") pos = strip.scrollLeft;
  else window.addEventListener("load", () => { pos = strip.scrollLeft; });
  requestAnimationFrame(tick);
})();
