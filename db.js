/* ================================================================
   db.js — طبقة الاتصال بقاعدة بيانات Supabase (النسخة الآمنة)
   ----------------------------------------------------------------
   المسؤوليات:
   1) جلب الكتالوج كله بطلب واحد: الدالة get_catalog() (كان 4 طلبات منفصلة).
   2) سلسلة احتياط ثلاثية إذا تعذّر الاتصال:
        الشبكة ← آخر نسخة في localStorage ← catalog.json (ملف ثابت بجانب الموقع)
      وإن فشل الكل يظهر شريط خطأ مع زر "إعادة المحاولة" بدل صفحة فارغة.
   3) يوفّر window.BoshiDB.createOrder / validateCoupon (استدعاءات RPC آمنة).
   4) يطبّق الإعدادات العامة (واتساب، الهاتف، البريد، سعر الصرف) على الصفحة.

   ملاحظة أمنية:
   - المفتاح أدناه من نوع "publishable": مصمَّم ليكون ظاهرًا في المتصفح، ولا يمنح
     أي قدرة بذاته. الحماية الحقيقية في قاعدة البيانات (RLS + الصلاحيات + دوال
     SECURITY DEFINER) — راجع supabase/01_schema.sql.
   - لا تضع هنا أبدًا مفتاح service_role / secret: ذلك يتجاوز كل الحماية.
   ================================================================ */
(function () {
  "use strict";

  var SUPABASE_URL = "https://gwenlqpuctchtultmxxg.supabase.co";
  var SUPABASE_KEY = "sb_publishable_qIv3lEo1hLhrW5NX--HdqQ_WKfJOkBj";
  var CACHE_KEY    = "boshi_db_cache_v2";   // v2: شكل البيانات الجديد (غيّر الرقم عند تغيير الشكل)
  var TIMEOUT_MS   = 6000;                  // مهلة الشبكة قبل الانتقال للاحتياط

  /* ---------- طلب HTTP مع مهلة ---------- */
  function request(path, opts) {
    opts = opts || {};
    var ctl = ("AbortController" in window) ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT_MS) : null;
    opts.headers = Object.assign({ apikey: SUPABASE_KEY, Accept: "application/json" }, opts.headers || {});
    if (ctl) opts.signal = ctl.signal;
    return fetch(SUPABASE_URL + "/rest/v1/" + path, opts).then(function (r) {
      if (timer) clearTimeout(timer);
      return r.text().then(function (text) {
        if (!r.ok) throw parseError(r, text);
        return text ? JSON.parse(text) : null;
      });
    }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  /* أخطاء الخادم المقصودة تبدأ برمز ثابت مثل "RATE_LIMITED" أو "PRICE_NOT_SET:اسم"
     (انظر create_order). نضع الرمز في err.code والباقي في err.arg.
     خطأ بلا code = مشكلة اتصال/خادم (وليس رفضًا لبيانات الزبون). */
  function parseError(r, text) {
    var j = {};
    try { j = JSON.parse(text); } catch (e) {}
    var msg = String(j.message || "");
    var err = new Error(msg || ("HTTP " + r.status));
    err.status = r.status;
    var m = /^([A-Z][A-Z_]+)(?::([\s\S]*))?$/.exec(msg);
    if (m) { err.code = m[1]; err.arg = m[2]; }
    return err;
  }

  function rpc(name, args) {
    return request("rpc/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args || {})
    });
  }

  /* ---------- التحقق من سلامة شكل الكتالوج ---------- */
  function valid(db) {
    return !!db && Array.isArray(db.products) && db.products.length > 0 &&
           Array.isArray(db.categories) && db.categories.length > 0;
  }

  /* ---------- تحميل الكتالوج (شبكة ← كاش ← ملف ثابت) ---------- */
  function loadCatalog() {
    return rpc("get_catalog").then(function (db) {
      if (!valid(db)) throw new Error("empty catalog");
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), db: db })); } catch (e) {}
      return db;
    }).catch(function (e) {
      console.warn("Supabase unavailable → fallback:", e && e.message);
      var cached = null;
      try { cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e2) {}
      if (cached && valid(cached.db)) { cached.db.stale = true; return cached.db; }
      return fetch("catalog.json", { cache: "no-store" }).then(function (r) {
        if (!r.ok) throw new Error("catalog.json HTTP " + r.status);
        return r.json();
      }).then(function (db) {
        if (!valid(db)) throw new Error("bad catalog.json");
        db.stale = true;
        return db;
      });
    });
  }

  /* ---------- الإعدادات العامة على الصفحة ---------- */
  function applySettings(s) {
    s = s || {};
    // سعر الصرف: القيمة من القاعدة تغلب rate.js (الذي صار احتياطًا فقط)
    var r = Number(s.syp_rate);
    if (isFinite(r) && r > 0) window.SYP_RATE = r;

    var wa = String(s.whatsapp || "").replace(/\D/g, "");
    var link = document.getElementById("footerWhatsapp");
    if (link && wa.length >= 8 && wa.length <= 15) link.href = "https://wa.me/" + wa;

    var ph = document.getElementById("footerPhone");
    if (ph && s.phone_display) ph.textContent = "📞 " + s.phone_display;

    var em = document.getElementById("footerEmail");
    // نقبل شكل بريد بسيطًا فقط قبل وضعه في href (يمنع javascript: وما شابه)
    if (em && /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/.test(s.contact_email || "")) {
      em.textContent = s.contact_email;
      em.href = "mailto:" + s.contact_email;
    }
  }

  /* ---------- واجهة الطلبات والكوبونات ---------- */
  window.BoshiDB = {
    // order = { customer:{name,phone,address,notes}, items:[{id,qty,selection}], coupon, website }
    // يرجع { ok, order_no, subtotal_usd, discount_usd, total_usd, syp_rate, coupon, lines[] }
    createOrder: function (order) { return rpc("create_order", { p_order: order }); },
    // يرجع { valid, code, kind, value, discount } أو { valid:false, reason }
    validateCoupon: function (code, subtotal) {
      return rpc("validate_coupon", { p_code: code, p_subtotal: Number(subtotal) || 0 });
    }
  };

  /* ---------- شريط الخطأ إذا فشل كل شيء ---------- */
  function showFatal() {
    var box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.style.cssText = "margin:80px auto;max-width:420px;padding:24px;text-align:center;" +
                        "font-family:Tajawal,Arial,sans-serif;direction:rtl;border:1px solid #ccc;border-radius:12px;";
    var p = document.createElement("p");
    p.textContent = "تعذّر تحميل المنتجات. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.";
    var b = document.createElement("button");
    b.type = "button"; b.textContent = "إعادة المحاولة";
    b.style.cssText = "padding:10px 20px;border-radius:8px;border:0;background:#1c2260;color:#fff;cursor:pointer;";
    b.addEventListener("click", function () { location.reload(); });
    box.appendChild(p); box.appendChild(b);
    var splash = document.getElementById("splashScreen");
    if (splash) splash.remove();
    document.body.classList.remove("splash-active");
    document.body.appendChild(box);
  }

  loadCatalog().then(function (db) {
    window.__DB = db;
    applySettings(db.settings);
    var s = document.createElement("script");
    s.src = "script.js";
    document.body.appendChild(s);
  }).catch(function (e) {
    console.error("catalog failed", e);
    showFatal();
  });
})();
