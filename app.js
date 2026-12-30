/* =========================================
   QuickBill — Shopkeeper Bill Generator
   Zero-dependency ES6 + localStorage
   ========================================= */

(function () {
  "use strict";

  const TOKEN_KEY = "quickbill_session_token";
  const API_BASE = window.location.protocol.startsWith("http") ? "" : "http://localhost:8000";

  const DEFAULT_SETTINGS = {
    shopName: "My Shop",
    tagline: "",
    phone: "",
    email: "",
    address: "",
    taxId: "",
    paymentInfo: "",
    currency: "₹",
    prefix: "",
    footer: "",
  };

  async function apiFetch(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (authToken) headers["Authorization"] = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Application State
  let authToken = localStorage.getItem(TOKEN_KEY) || null;
  let currentUser = null;
  let authMode = "login";

  let settings = structuredClone ? structuredClone(DEFAULT_SETTINGS) : JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  let products = [];
  let bills = [];
  let nextSeq = 1;
  let printFormat = "a4";
  let editingBillId = null;
  let currentItems = [];
  let lastVersion = null;
  let syncTimer = null;

  function showAuthGate(msg) {
    $("authGate").hidden = false;
    $("appShell").hidden = true;
    const errEl = $("authError");
    if (msg) {
      errEl.textContent = msg;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
    }
    $("authPassword").value = "";
    $("authUsername").focus();
  }

  async function enterAppWithSession(token) {
    authToken = token;
    localStorage.setItem(TOKEN_KEY, token);
    const state = await apiFetch("/api/state");
    currentUser = state.username;
    settings = state.settings || { ...DEFAULT_SETTINGS };
    products = Array.isArray(state.products) ? state.products : [];
    bills = Array.isArray(state.bills) ? state.bills : [];
    nextSeq = Number(state.nextSeq) || 1;
    $("authGate").hidden = true;
    $("appShell").hidden = false;
    syncHeaderAndBadges();
    renderQuickAdd();
    fillSettingsForm();
    resetBillForm();
    renderDashboard();
    switchView("dashboard");
    startLiveSync();
  }

  function startLiveSync() {
    stopLiveSync();
    const pill = $("liveSyncPill");
    if (pill) {
      pill.textContent = "● Live";
      pill.classList.remove("offline");
    }
    syncTimer = setInterval(async () => {
      if (!authToken || !currentUser) return;
      try {
        const res = await apiFetch("/api/version");
        if (pill) {
          pill.textContent = "● Live";
          pill.classList.remove("offline");
        }
        if (lastVersion !== null && res.version !== lastVersion) {
          lastVersion = res.version;
          const state = await apiFetch("/api/state");
          settings = state.settings || settings;
          products = Array.isArray(state.products) ? state.products : products;
          bills = Array.isArray(state.bills) ? state.bills : bills;
          nextSeq = Number(state.nextSeq) || nextSeq;
          syncHeaderAndBadges();
          renderQuickAdd();
          renderDashboard();
          if ($("view-history").classList.contains("active")) renderHistory();
          if ($("view-today").classList.contains("active")) renderTodayCollection();
          const activeTag = document.activeElement?.tagName;
          if ($("view-products").classList.contains("active") && activeTag !== "INPUT") {
            renderProductsTable();
          }
        } else {
          lastVersion = res.version;
        }
      } catch {
        if (pill) {
          pill.textContent = "● Offline";
          pill.classList.add("offline");
        }
      }
    }, 3000);
  }

  function stopLiveSync() {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    lastVersion = null;
  }

  // DOM Cache
  const $ = (id) => document.getElementById(id);

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredClone ? structuredClone(fallback) : JSON.parse(JSON.stringify(fallback));
      return JSON.parse(raw);
    } catch {
      return structuredClone ? structuredClone(fallback) : JSON.parse(JSON.stringify(fallback));
    }
  }

  function saveAll() {
    // Persistence is handled directly by the Python SQLite backend via API calls.
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatMoney(num) {
    const val = Number(num) || 0;
    const sym = settings.currency || "₹";
    const locale = sym === "₹" ? "en-IN" : "en-US";
    const formatted = Math.abs(val).toLocaleString(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return val < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`;
  }

  function formatDateDisplay(iso) {
    if (!iso) return "";
    const parts = iso.split("-");
    if (parts.length !== 3) return iso;
    const [y, m, d] = parts;
    return `${d}/${m}/${y}`;
  }

  function generateInvoiceNumber() {
    const prefix = settings.prefix ?? "";
    if (!prefix) return "";
    return `${prefix}${String(nextSeq).padStart(4, "0")}`;
  }

  function toast(message, type = "default") {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2800);
  }

  function confirmAction(title, message, okText = "Delete") {
    return new Promise((resolve) => {
      const dialog = $("confirmDialog");
      $("confirmTitle").textContent = title;
      $("confirmMessage").textContent = message;
      $("confirmOkBtn").textContent = okText;
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
        dialog.addEventListener(
          "close",
          () => resolve(dialog.returnValue === "confirm"),
          { once: true }
        );
      } else {
        resolve(window.confirm(`${title}\n${message}`));
      }
    });
  }

  // Amount in Words
  function numberToWords(amount) {
    const currencyNames = {
      "₹": { major: "Rupees", minor: "Paise", indian: true },
      $: { major: "Dollars", minor: "Cents", indian: false },
      "€": { major: "Euros", minor: "Cents", indian: false },
      "£": { major: "Pounds", minor: "Pence", indian: false },
    };
    const cfg = currencyNames[settings.currency] || { major: "", minor: "Cents", indian: false };

    const ones = [
      "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
      "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
      "Seventeen", "Eighteen", "Nineteen",
    ];
    const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

    function twoDigits(n) {
      if (n < 20) return ones[n];
      return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
    }

    function threeDigits(n) {
      const h = Math.floor(n / 100);
      const r = n % 100;
      let out = "";
      if (h) out += ones[h] + " Hundred";
      if (r) out += (out ? " " : "") + twoDigits(r);
      return out;
    }

    function convertInt(n) {
      if (n === 0) return "Zero";
      let words = "";
      if (cfg.indian) {
        const crore = Math.floor(n / 10000000);
        n %= 10000000;
        const lakh = Math.floor(n / 100000);
        n %= 100000;
        const thousand = Math.floor(n / 1000);
        n %= 1000;
        if (crore) words += convertInt(crore) + " Crore ";
        if (lakh) words += twoDigits(lakh) + " Lakh ";
        if (thousand) words += twoDigits(thousand) + " Thousand ";
        if (n) words += threeDigits(n);
      } else {
        const million = Math.floor(n / 1000000);
        n %= 1000000;
        const thousand = Math.floor(n / 1000);
        n %= 1000;
        if (million) words += convertInt(million) + " Million ";
        if (thousand) words += threeDigits(thousand) + " Thousand ";
        if (n) words += threeDigits(n);
      }
      return words.trim();
    }

    const rounded = Math.max(0, Number(amount) || 0);
    const whole = Math.floor(rounded);
    const frac = Math.round((rounded - whole) * 100);
    let result = `${convertInt(whole)} ${cfg.major}`.trim();
    if (frac > 0) {
      result += ` and ${twoDigits(frac)} ${cfg.minor}`;
    }
    return result + " Only";
  }

  // Calculations
  function computeTotals() {
    const cleanItems = currentItems.map((it) => {
      const qty = Math.max(0, Number(it.qty) || 0);
      const price = Math.max(0, Number(it.price) || 0);
      const tax = Math.max(0, Math.min(100, Number(it.tax) || 0));
      const base = qty * price;
      return { ...it, qty, price, tax, base };
    });

    const subtotal = cleanItems.reduce((sum, it) => sum + it.base, 0);
    const discountValue = Math.max(0, Number($("discountValue").value) || 0);
    const discountType = $("discountType").value;

    let discountAmt = discountType === "percent" ? subtotal * (Math.min(100, discountValue) / 100) : discountValue;
    discountAmt = Math.min(subtotal, discountAmt);

    // Apply discount proportionally across items before calculating tax
    const discountFactor = subtotal > 0 ? (subtotal - discountAmt) / subtotal : 1;
    let taxAmt = 0;
    cleanItems.forEach((it) => {
      const taxable = it.base * discountFactor;
      const itemTax = taxable * (it.tax / 100);
      it.taxAmt = itemTax;
      it.lineTotal = it.base;
      taxAmt += itemTax;
    });

    const rawTotal = subtotal - discountAmt + taxAmt;
    const roundOff = $("toggleRoundOff").checked;
    const grandTotal = roundOff ? Math.round(rawTotal) : Number(rawTotal.toFixed(2));
    const roundDiff = Number((grandTotal - rawTotal).toFixed(2));

    const paidRaw = $("amountPaid").value.trim();
    const paymentMode = $("paymentMode").value;
    let paid;
    if (paymentMode === "Split") {
      const sCash = Math.max(0, Number($("splitCash").value) || 0);
      const sUpi = Math.max(0, Number($("splitUpi").value) || 0);
      const sCard = Math.max(0, Number($("splitCard").value) || 0);
      paid = sCash + sUpi + sCard;
    } else if (paidRaw === "") {
      paid = 0;
    } else {
      paid = Math.max(0, Number(paidRaw) || 0);
    }

    const balance = Math.max(0, Number((grandTotal - paid).toFixed(2)));
    let status = "Unpaid";
    if (grandTotal === 0 || balance <= 0.005) status = "Paid";
    else if (paid > 0) status = "Partial";

    return {
      items: cleanItems,
      subtotal: Number(subtotal.toFixed(2)),
      discountAmt: Number(discountAmt.toFixed(2)),
      taxAmt: Number(taxAmt.toFixed(2)),
      roundDiff,
      grandTotal,
      paid: Number(paid.toFixed(2)),
      balance,
      status,
    };
  }

  // Navigation
  function switchView(viewName) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".view").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${viewName}`);
    });
    if (viewName === "dashboard") renderDashboard();
    if (viewName === "today") renderTodayCollection();
    if (viewName === "history") renderHistory();
    if (viewName === "products") renderProductsTable();
    if (viewName === "profile" || viewName === "settings") fillSettingsForm();
    if (viewName === "billing") renderPreview();
  }

  // Helper: Get breakdown of payments for a given date (YYYY-MM-DD)
  function getDailyStats(dateISO) {
    const dayBills = bills.filter((b) => b.date === dateISO);
    let totalSales = 0;
    let totalCollected = 0;
    let totalPending = 0;
    let cashAmt = 0;
    let upiAmt = 0;
    let cardAmt = 0;

    dayBills.forEach((b) => {
      const grand = Number(b.totals?.grandTotal) || 0;
      const paid = Number(b.totals?.paid) || 0;
      const bal = Number(b.totals?.balance) || 0;
      totalSales += grand;
      totalCollected += paid;
      totalPending += bal;

      if (b.paymentMode === "Split" && b.split) {
        cashAmt += Number(b.split.cash) || 0;
        upiAmt += Number(b.split.upi) || 0;
        cardAmt += Number(b.split.card) || 0;
      } else if (b.paymentMode === "UPI") {
        upiAmt += paid;
      } else if (b.paymentMode === "Card" || b.paymentMode === "Bank Transfer") {
        cardAmt += paid;
      } else {
        cashAmt += paid;
      }
    });

    return {
      bills: dayBills,
      count: dayBills.length,
      totalSales,
      totalCollected,
      totalPending,
      cashAmt,
      upiAmt,
      cardAmt,
    };
  }

  // Dashboard (Landing Page)
  function renderDashboard() {
    const today = todayISO();
    const stats = getDailyStats(today);

    $("heroShopTitle").textContent = settings.shopName || "Welcome to QuickBill";
    $("heroTodayDate").textContent = `Today: ${formatDateDisplay(today)}`;
    const nextInv = generateInvoiceNumber();
    $("dashNextInv").textContent = nextInv ? `Next: ${nextInv}` : "Manual Bill Number";
    $("dashTodayCollected").textContent = formatMoney(stats.totalCollected);
    $("dashTotalBills").textContent = `${bills.length} Bill${bills.length === 1 ? "" : "s"} Saved`;
    $("dashTotalProducts").textContent = `${products.length} Product${products.length === 1 ? "" : "s"}`;
    $("dashUpiId").textContent = settings.paymentInfo ? `UPI: ${settings.paymentInfo}` : "UPI: Not set";

    $("dashTodayBreakdown").innerHTML = `
      <div class="stat-card">
        <div class="stat-label">Bills Generated Today</div>
        <div class="stat-value">${stats.count}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">UPI Collected Today</div>
        <div class="stat-value">${esc(formatMoney(stats.upiAmt))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Cash Collected Today</div>
        <div class="stat-value">${esc(formatMoney(stats.cashAmt))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Card / Bank Today</div>
        <div class="stat-value">${esc(formatMoney(stats.cardAmt))}</div>
      </div>
    `;
  }

  // Today Collection View
  function renderTodayCollection() {
    const dateInput = $("collectionDateFilter");
    if (!dateInput.value) dateInput.value = todayISO();
    const selectedDate = dateInput.value;
    const stats = getDailyStats(selectedDate);

    $("todayViewSubtitle").textContent =
      selectedDate === todayISO()
        ? `Live breakdown of all bills dated today (${formatDateDisplay(selectedDate)}).`
        : `Collection breakdown for ${formatDateDisplay(selectedDate)}.`;

    $("todayStatsRow").innerHTML = `
      <div class="stat-card">
        <div class="stat-label">Total Collected (${esc(formatDateDisplay(selectedDate))})</div>
        <div class="stat-value">${esc(formatMoney(stats.totalCollected))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">UPI Payments</div>
        <div class="stat-value">${esc(formatMoney(stats.upiAmt))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Cash Payments</div>
        <div class="stat-value">${esc(formatMoney(stats.cashAmt))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Pending Balance</div>
        <div class="stat-value">${esc(formatMoney(stats.totalPending))}</div>
      </div>
    `;

    const tbody = $("todayTableBody");
    if (stats.bills.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No bills recorded on ${esc(formatDateDisplay(selectedDate))}.</td></tr>`;
      return;
    }

    tbody.innerHTML = stats.bills
      .map((b) => {
        const st = b.totals?.status || "Unpaid";
        const cls = st === "Paid" ? "status-paid" : st === "Partial" ? "status-partial" : "status-unpaid";
        const modeLabel =
          b.paymentMode === "Split" && b.split
            ? `Split (C:${b.split.cash} U:${b.split.upi} K:${b.split.card})`
            : b.paymentMode || "Cash";
        return `
          <tr>
            <td><strong>${esc(b.invoiceNumber)}</strong></td>
            <td>${esc(b.customerName)}</td>
            <td>${esc(modeLabel)}</td>
            <td class="text-right">${esc(formatMoney(b.totals?.grandTotal || 0))}</td>
            <td class="text-right"><strong>${esc(formatMoney(b.totals?.paid || 0))}</strong></td>
            <td class="text-right">${esc(formatMoney(b.totals?.balance || 0))}</td>
            <td><span class="inv-status-pill ${cls}">${esc(st)}</span></td>
            <td class="text-right">
              <button type="button" class="btn btn-secondary btn-xs" data-today-open="${esc(b.id)}">Open</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  // UPI QR Helper
  function buildUpiInfo(amountOverride) {
    const upiId = ($("billUpiId").value || settings.paymentInfo || "").trim();
    const shopName = (settings.shopName || "Shop").trim();
    const invNo = ($("invoiceNumber").value || generateInvoiceNumber()).trim();
    const amount = Math.max(0, Number(amountOverride) || 0);
    if (!upiId) return null;
    const params = new URLSearchParams({
      pa: upiId,
      pn: shopName,
      am: amount.toFixed(2),
      cu: "INR",
      tn: `Bill ${invNo}`,
    });
    const upiUri = `upi://pay?${params.toString()}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=4&data=${encodeURIComponent(upiUri)}`;
    return { upiId, amount, upiUri, qrUrl };
  }

  function updatePaymentPanels(t) {
    const mode = $("paymentMode").value;
    const showSplit = mode === "Split";
    const splitUpiVal = Math.max(0, Number($("splitUpi").value) || 0);
    const showUpi = mode === "UPI" || (showSplit && splitUpiVal > 0);

    $("splitPaymentPanel").hidden = !showSplit;
    $("upiPaymentPanel").hidden = !showUpi;

    if (showSplit) {
      $("amountPaid").value = t.paid > 0 ? String(t.paid) : "";
    }

    if (showUpi) {
      const targetAmt = showSplit
        ? splitUpiVal
        : $("billUpiAmount").value.trim() !== ""
          ? Math.max(0, Number($("billUpiAmount").value) || 0)
          : t.grandTotal;
      const info = buildUpiInfo(targetAmt);
      const img = $("upiQrImg");
      const fallback = $("upiQrFallback");
      const link = $("openUpiLink");

      if (info) {
        link.href = info.upiUri;
        link.style.pointerEvents = "auto";
        link.style.opacity = "1";
        if (img.dataset.lastSrc !== info.qrUrl) {
          img.dataset.lastSrc = info.qrUrl;
          img.hidden = false;
          fallback.hidden = true;
          img.src = info.qrUrl;
        }
      } else {
        img.hidden = true;
        fallback.hidden = false;
        link.href = "#";
        link.style.pointerEvents = "none";
        link.style.opacity = "0.5";
      }
    }
  }

  // Header & Badges
  function syncHeaderAndBadges() {
    $("headerShopName").textContent = settings.shopName || "QuickBill";
    $("billCountBadge").textContent = String(bills.length);
    $("navProfileLabel").textContent = currentUser ? currentUser : "Profile";
    $("profileActiveUser").textContent = currentUser || "—";
  }

  // Quick Add Chips & Datalist
  function renderQuickAdd() {
    const chips = $("quickAddChips");
    const datalist = $("productSuggestions");

    datalist.innerHTML = products
      .map((p) => `<option value="${esc(p.name)}">${esc(formatMoney(p.price))} / ${esc(p.unit)}</option>`)
      .join("");

    if (products.length === 0) {
      chips.innerHTML = `<span class="muted-text">No catalog items yet. Add products in the Products tab.</span>`;
      return;
    }

    chips.innerHTML = products
      .slice(0, 12)
      .map(
        (p) =>
          `<button type="button" class="chip-btn" data-product-id="${esc(p.id)}">
            <span>+ ${esc(p.name)}</span>
            <span class="chip-price">${esc(formatMoney(p.price))}</span>
          </button>`
      )
      .join("");
  }

  function addProductToBill(product) {
    const existing = currentItems.find(
      (it) => it.name.trim().toLowerCase() === product.name.trim().toLowerCase() && Number(it.price) === Number(product.price)
    );
    if (existing) {
      existing.qty = (Number(existing.qty) || 0) + 1;
    } else {
      // Reuse first empty row if available
      const emptyIdx = currentItems.findIndex((it) => !it.name.trim() && Number(it.price) === 0);
      const newItem = {
        name: product.name,
        qty: 1,
        unit: product.unit || "pcs",
        price: Number(product.price) || 0,
        tax: Number(product.tax) || 0,
      };
      if (emptyIdx >= 0) currentItems[emptyIdx] = newItem;
      else currentItems.push(newItem);
    }
    renderItemsEditor();
    renderPreview();
  }

  // Items Editor Rendering
  function renderItemsEditor() {
    const tbody = $("itemsBody");
    const unitOptions = ["pcs", "kg", "g", "L", "pkt", "box", "doz", "mtr", "set"];

    tbody.innerHTML = currentItems
      .map((item, idx) => {
        const lineAmt = (Number(item.qty) || 0) * (Number(item.price) || 0);
        const optionsHtml = unitOptions
          .map((u) => `<option value="${u}" ${item.unit === u ? "selected" : ""}>${u}</option>`)
          .join("");
        return `
          <tr data-idx="${idx}">
            <td>
              <input type="text" class="item-name" list="productSuggestions" value="${esc(item.name)}" placeholder="Item name" data-field="name">
            </td>
            <td>
              <input type="number" min="0" step="0.01" value="${esc(item.qty)}" data-field="qty">
            </td>
            <td>
              <select data-field="unit">${optionsHtml}</select>
            </td>
            <td>
              <input type="number" min="0" step="0.01" value="${esc(item.price)}" data-field="price">
            </td>
            <td>
              <input type="number" min="0" max="100" step="0.1" value="${esc(item.tax)}" data-field="tax">
            </td>
            <td class="line-total-cell" data-line-total="${idx}">${esc(formatMoney(lineAmt))}</td>
            <td class="col-act">
              <button type="button" class="icon-btn remove-item-btn" data-remove="${idx}" title="Remove item" aria-label="Remove item">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
              </button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function updateLineTotalsInPlace() {
    currentItems.forEach((item, idx) => {
      const cell = document.querySelector(`[data-line-total="${idx}"]`);
      if (cell) {
        const amt = (Number(item.qty) || 0) * (Number(item.price) || 0);
        cell.textContent = formatMoney(amt);
      }
    });
  }

  // Invoice Preview Rendering (A4 & Thermal 80mm)
  function renderPreview() {
    const preview = $("invoicePreview");
    preview.className = `invoice-sheet format-${printFormat}`;

    const t = computeTotals();
    const invNo = $("invoiceNumber").value.trim() || generateInvoiceNumber() || `BILL-${nextSeq}`;
    const dateStr = formatDateDisplay($("invoiceDate").value || todayISO());
    const paymentMode = $("paymentMode").value;
    const custName = $("customerName").value.trim() || "Walk-in Customer";
    const custPhone = $("customerPhone").value.trim();
    const custAddress = $("customerAddress").value.trim();
    const custTaxId = $("customerTaxId").value.trim();
    const notes = $("billNotes").value.trim() || settings.footer || "";
    const splitGst = $("toggleSplitGst").checked;
    const showWords = $("toggleShowWords").checked;
    const showQrOnBill = $("toggleShowQrOnBill").checked;
    const upiTargetAmt = paymentMode === "Split" ? Math.max(0, Number($("splitUpi").value) || 0) : t.balance > 0 ? t.balance : t.grandTotal;
    const upiInfo = showQrOnBill ? buildUpiInfo(upiTargetAmt) : null;
    updatePaymentPanels(t);
    const visibleItems = t.items.filter((it) => it.name.trim() || it.price > 0);
    const statusClass = t.status === "Paid" ? "status-paid" : t.status === "Partial" ? "status-partial" : "status-unpaid";

    if (printFormat === "thermal") {
      preview.innerHTML = `
        <div class="thermal-center">
          <h2 class="thermal-shop">${esc(settings.shopName)}</h2>
          ${settings.tagline ? `<div>${esc(settings.tagline)}</div>` : ""}
          ${settings.address ? `<div>${esc(settings.address)}</div>` : ""}
          ${settings.phone ? `<div>Ph: ${esc(settings.phone)}</div>` : ""}
          ${settings.taxId ? `<div>GSTIN: ${esc(settings.taxId)}</div>` : ""}
        </div>
        <hr class="thermal-dash">
        <div class="thermal-row"><span>Bill: <strong>${esc(invNo)}</strong></span><span>${esc(dateStr)}</span></div>
        <div class="thermal-row"><span>Cust: ${esc(custName)}</span><span>${esc(paymentMode)}</span></div>
        ${custPhone ? `<div>Ph: ${esc(custPhone)}</div>` : ""}
        <hr class="thermal-dash">
        <table class="thermal-items">
          <thead>
            <tr>
              <th>Item</th>
              <th class="num">Qty</th>
              <th class="num">Rate</th>
              <th class="num">Amt</th>
            </tr>
          </thead>
          <tbody>
            ${
              visibleItems.length
                ? visibleItems
                    .map(
                      (it) => `
                  <tr>
                    <td>${esc(it.name || "Item")}${it.tax > 0 ? ` <small>(${it.tax}%)</small>` : ""}</td>
                    <td class="num">${esc(it.qty)}</td>
                    <td class="num">${esc(it.price.toFixed(2))}</td>
                    <td class="num">${esc(it.lineTotal.toFixed(2))}</td>
                  </tr>`
                    )
                    .join("")
                : `<tr><td colspan="4" class="thermal-center">No items added</td></tr>`
            }
          </tbody>
        </table>
        <hr class="thermal-dash">
        <div class="thermal-row"><span>Subtotal</span><span>${esc(formatMoney(t.subtotal))}</span></div>
        ${t.discountAmt > 0 ? `<div class="thermal-row"><span>Discount</span><span>-${esc(formatMoney(t.discountAmt))}</span></div>` : ""}
        ${
          t.taxAmt > 0
            ? splitGst
              ? `<div class="thermal-row"><span>CGST</span><span>${esc(formatMoney(t.taxAmt / 2))}</span></div>
                 <div class="thermal-row"><span>SGST</span><span>${esc(formatMoney(t.taxAmt / 2))}</span></div>`
              : `<div class="thermal-row"><span>Tax</span><span>${esc(formatMoney(t.taxAmt))}</span></div>`
            : ""
        }
        ${Math.abs(t.roundDiff) >= 0.005 ? `<div class="thermal-row"><span>Round Off</span><span>${t.roundDiff > 0 ? "+" : ""}${esc(formatMoney(t.roundDiff))}</span></div>` : ""}
        <hr class="thermal-dash">
        <div class="thermal-row thermal-grand"><span>TOTAL</span><span>${esc(formatMoney(t.grandTotal))}</span></div>
        <div class="thermal-row"><span>Paid (${esc(t.status)})</span><span>${esc(formatMoney(t.paid))}</span></div>
        ${t.balance > 0 ? `<div class="thermal-row"><span><strong>Balance Due</strong></span><span><strong>${esc(formatMoney(t.balance))}</strong></span></div>` : ""}
        ${settings.paymentInfo ? `<hr class="thermal-dash"><div class="thermal-center">UPI: ${esc(settings.paymentInfo)}</div>` : ""}
        <hr class="thermal-dash">
        <div class="thermal-center">${esc(notes || "Thank you! Visit again.")}</div>
      `;
      return;
    }

    // Standard A4 Invoice Template
    preview.innerHTML = `
      <div class="inv-header">
        <div>
          <h2 class="inv-shop-name">${esc(settings.shopName)}</h2>
          ${settings.tagline ? `<p class="inv-tagline">${esc(settings.tagline)}</p>` : ""}
          <div class="inv-shop-meta">
            ${settings.address ? `<div>${esc(settings.address)}</div>` : ""}
            <div>
              ${settings.phone ? `Phone: ${esc(settings.phone)}` : ""}
              ${settings.phone && settings.email ? " &nbsp;|&nbsp; " : ""}
              ${settings.email ? `Email: ${esc(settings.email)}` : ""}
            </div>
            ${settings.taxId ? `<div><strong>GSTIN / Tax ID:</strong> ${esc(settings.taxId)}</div>` : ""}
          </div>
        </div>
        <div class="inv-badge-block">
          <div class="inv-doc-type">Tax Invoice</div>
          <div class="inv-meta-line">Invoice #: <strong>${esc(invNo)}</strong></div>
          <div class="inv-meta-line">Date: <strong>${esc(dateStr)}</strong></div>
          <div class="inv-meta-line">Mode: <strong>${esc(paymentMode)}</strong></div>
        </div>
      </div>

      <div class="inv-parties">
        <div>
          <div class="inv-section-label">Bill To</div>
          <div class="inv-cust-name">${esc(custName)}</div>
          <div class="inv-cust-meta">
            ${custPhone ? `<div>Phone: ${esc(custPhone)}</div>` : ""}
            ${custAddress ? `<div>${esc(custAddress)}</div>` : ""}
            ${custTaxId ? `<div>GSTIN: ${esc(custTaxId)}</div>` : ""}
          </div>
        </div>
        <div style="text-align:right">
          <div class="inv-section-label">Payment Status</div>
          <span class="inv-status-pill ${statusClass}">${esc(t.status)}</span>
          ${settings.paymentInfo ? `<div class="inv-cust-meta" style="margin-top:6px">UPI / Pay: <strong>${esc(settings.paymentInfo)}</strong></div>` : ""}
        </div>
      </div>

      <table class="inv-table">
        <thead>
          <tr>
            <th style="width:6%">#</th>
            <th style="width:40%">Item Description</th>
            <th class="num" style="width:12%">Qty</th>
            <th class="num" style="width:14%">Rate</th>
            <th class="num" style="width:11%">Tax</th>
            <th class="num" style="width:17%">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${
            visibleItems.length
              ? visibleItems
                  .map(
                    (it, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><strong>${esc(it.name || "Item")}</strong></td>
                  <td class="num">${esc(it.qty)} ${esc(it.unit)}</td>
                  <td class="num">${esc(formatMoney(it.price))}</td>
                  <td class="num">${it.tax ? esc(it.tax) + "%" : "—"}</td>
                  <td class="num"><strong>${esc(formatMoney(it.lineTotal))}</strong></td>
                </tr>`
                  )
                  .join("")
              : `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:18px;">Add items to generate bill preview</td></tr>`
          }
        </tbody>
      </table>

      <div class="inv-summary-wrap">
        <div class="inv-notes-block">
          ${showWords ? `<div class="inv-words"><strong>In Words:</strong> ${esc(numberToWords(t.grandTotal))}</div>` : ""}
          ${notes ? `<div><strong>Note:</strong> ${esc(notes)}</div>` : ""}
          ${
            upiInfo
              ? `<div class="inv-qr-wrap">
                   <img src="${esc(upiInfo.qrUrl)}" alt="UPI QR" onerror="this.style.display='none'">
                   <div>
                     <div><strong style="color:#0a0a0a">Scan & Pay via UPI</strong></div>
                     <div>UPI ID: <strong>${esc(upiInfo.upiId)}</strong></div>
                     <div><small>GPay / PhonePe / Paytm / BHIM</small></div>
                   </div>
                 </div>`
              : ""
          }
        </div>
        <div class="inv-totals">
          <div class="inv-tot-row"><span>Subtotal</span><span>${esc(formatMoney(t.subtotal))}</span></div>
          ${t.discountAmt > 0 ? `<div class="inv-tot-row"><span>Discount</span><span>-${esc(formatMoney(t.discountAmt))}</span></div>` : ""}
          ${
            t.taxAmt > 0
              ? splitGst
                ? `<div class="inv-tot-row"><span>CGST</span><span>${esc(formatMoney(t.taxAmt / 2))}</span></div>
                   <div class="inv-tot-row"><span>SGST</span><span>${esc(formatMoney(t.taxAmt / 2))}</span></div>`
                : `<div class="inv-tot-row"><span>Total Tax</span><span>${esc(formatMoney(t.taxAmt))}</span></div>`
              : ""
          }
          ${Math.abs(t.roundDiff) >= 0.005 ? `<div class="inv-tot-row"><span>Round Off</span><span>${t.roundDiff > 0 ? "+" : ""}${esc(formatMoney(t.roundDiff))}</span></div>` : ""}
          <div class="inv-tot-row grand"><span>Grand Total</span><span>${esc(formatMoney(t.grandTotal))}</span></div>
          <div class="inv-tot-row"><span>Amount Paid</span><span>${esc(formatMoney(t.paid))}</span></div>
          ${
            t.balance > 0
              ? `<div class="inv-tot-row balance"><span>Balance Due</span><span>${esc(formatMoney(t.balance))}</span></div>`
              : `<div class="inv-tot-row paid-ok"><span>Balance Due</span><span>${esc(formatMoney(0))}</span></div>`
          }
        </div>
      </div>

      <div class="inv-footer">
        <div>This is a computer-generated invoice.</div>
        <div class="inv-signature">
          <div class="inv-sig-line"></div>
          <div>For ${esc(settings.shopName)}</div>
        </div>
      </div>
    `;
  }

  // Bill Form Reset / Load / Save
  function resetBillForm(incrementPreview = false) {
    editingBillId = null;
    $("editorHeading").textContent = "Create New Bill";
    $("editorSub").textContent = "Fill in customer and item details. Live preview updates automatically.";
    $("saveBillBtnText").textContent = "Save Bill";

    $("invoiceNumber").value = generateInvoiceNumber();
    $("invoiceDate").value = todayISO();
    $("paymentMode").value = "Cash";
    $("customerName").value = "";
    $("customerPhone").value = "";
    $("customerAddress").value = "";
    $("customerTaxId").value = "";
    $("discountValue").value = "";
    $("discountType").value = "percent";
    $("amountPaid").value = "";
    $("billUpiId").value = settings.paymentInfo || "";
    $("billUpiAmount").value = "";
    $("splitCash").value = "";
    $("splitUpi").value = "";
    $("splitCard").value = "";
    $("billNotes").value = settings.footer || "";
    $("toggleRoundOff").checked = true;
    $("toggleSplitGst").checked = true;
    $("toggleShowWords").checked = true;
    $("toggleShowQrOnBill").checked = true;

    currentItems = [{ name: "", qty: "", unit: "pcs", price: "", tax: "" }];
    renderItemsEditor();
    renderPreview();
    if (!incrementPreview) return;
  }

  function loadBillIntoEditor(bill) {
    editingBillId = bill.id;
    $("editorHeading").textContent = `Editing ${bill.invoiceNumber}`;
    $("editorSub").textContent = "Modify details and click Update Bill to save changes.";
    $("saveBillBtnText").textContent = "Update Bill";

    $("invoiceNumber").value = bill.invoiceNumber;
    $("invoiceDate").value = bill.date;
    $("paymentMode").value = bill.paymentMode || "Cash";
    $("customerName").value = bill.customerName || "";
    $("customerPhone").value = bill.customerPhone || "";
    $("customerAddress").value = bill.customerAddress || "";
    $("customerTaxId").value = bill.customerTaxId || "";
    $("discountValue").value = bill.discountValue ?? 0;
    $("discountType").value = bill.discountType || "percent";
    $("amountPaid").value = bill.amountPaid ?? "";
    $("billUpiId").value = bill.upiId || settings.paymentInfo || "";
    $("billUpiAmount").value = "";
    $("splitCash").value = bill.split?.cash ?? 0;
    $("splitUpi").value = bill.split?.upi ?? 0;
    $("splitCard").value = bill.split?.card ?? 0;
    $("billNotes").value = bill.notes || "";
    $("toggleRoundOff").checked = bill.roundOff !== false;
    $("toggleSplitGst").checked = bill.splitGst !== false;
    $("toggleShowWords").checked = bill.showWords !== false;
    $("toggleShowQrOnBill").checked = bill.showQrOnBill !== false;

    currentItems = (bill.items || []).map((it) => ({ ...it }));
    if (currentItems.length === 0) currentItems.push({ name: "", qty: 1, unit: "pcs", price: 0, tax: 0 });

    renderItemsEditor();
    switchView("billing");
    toast(`Loaded ${bill.invoiceNumber}`);
  }

  async function saveCurrentBill() {
    const t = computeTotals();
    const validItems = t.items
      .filter((it) => it.name.trim() || it.price > 0)
      .map(({ name, qty, unit, price, tax }) => ({ name: name.trim() || "Item", qty, unit, price, tax }));

    if (validItems.length === 0) {
      toast("Please add at least one item to save the bill.", "error");
      return;
    }

    const invNo = $("invoiceNumber").value.trim() || generateInvoiceNumber() || `BILL-${nextSeq}`;
    const billObj = {
      id: editingBillId || uid(),
      invoiceNumber: invNo,
      date: $("invoiceDate").value || todayISO(),
      paymentMode: $("paymentMode").value,
      customerName: $("customerName").value.trim() || "Walk-in Customer",
      customerPhone: $("customerPhone").value.trim(),
      customerAddress: $("customerAddress").value.trim(),
      customerTaxId: $("customerTaxId").value.trim(),
      items: validItems,
      discountValue: Number($("discountValue").value) || 0,
      discountType: $("discountType").value,
      roundOff: $("toggleRoundOff").checked,
      splitGst: $("toggleSplitGst").checked,
      showWords: $("toggleShowWords").checked,
      showQrOnBill: $("toggleShowQrOnBill").checked,
      upiId: ($("billUpiId").value || settings.paymentInfo || "").trim(),
      split:
        $("paymentMode").value === "Split"
          ? {
              cash: Math.max(0, Number($("splitCash").value) || 0),
              upi: Math.max(0, Number($("splitUpi").value) || 0),
              card: Math.max(0, Number($("splitCard").value) || 0),
            }
          : null,
      amountPaid: t.paid,
      notes: $("billNotes").value.trim(),
      totals: {
        subtotal: t.subtotal,
        discountAmt: t.discountAmt,
        taxAmt: t.taxAmt,
        roundDiff: t.roundDiff,
        grandTotal: t.grandTotal,
        paid: t.paid,
        balance: t.balance,
        status: t.status,
      },
      createdAt: Date.now(),
    };

    try {
      if (editingBillId) {
        const res = await apiFetch(`/api/bills/${encodeURIComponent(editingBillId)}`, {
          method: "PUT",
          body: JSON.stringify(billObj),
        });
        const idx = bills.findIndex((b) => b.id === editingBillId);
        if (idx >= 0) bills[idx] = res.bill;
        else bills.unshift(res.bill);
        toast(`Updated ${invNo}`, "success");
      } else {
        const res = await apiFetch("/api/bills", {
          method: "POST",
          body: JSON.stringify(billObj),
        });
        bills.unshift(res.bill);
        nextSeq = Number(res.nextSeq) || nextSeq + 1;
        toast(`Saved ${invNo}`, "success");
      }
      syncHeaderAndBadges();
      renderDashboard();
      editingBillId = billObj.id;
      $("editorHeading").textContent = `Saved: ${invNo}`;
      $("saveBillBtnText").textContent = "Update Bill";
      renderPreview();
    } catch (err) {
      toast(err.message || "Failed to save bill to backend.", "error");
    }
  }

  // History View
  function renderHistory() {
    const query = ($("historySearch").value || "").trim().toLowerCase();
    const statusFilter = $("historyStatusFilter").value;

    const totalRevenue = bills.reduce((s, b) => s + (b.totals?.grandTotal || 0), 0);
    const totalCollected = bills.reduce((s, b) => s + (b.totals?.paid || 0), 0);
    const totalPending = bills.reduce((s, b) => s + (b.totals?.balance || 0), 0);

    $("historyStats").innerHTML = `
      <div class="stat-card">
        <div class="stat-label">Total Bills</div>
        <div class="stat-value">${bills.length}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Total Sales</div>
        <div class="stat-value">${esc(formatMoney(totalRevenue))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Amount Collected</div>
        <div class="stat-value success">${esc(formatMoney(totalCollected))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Pending Balance</div>
        <div class="stat-value ${totalPending > 0 ? "danger" : ""}">${esc(formatMoney(totalPending))}</div>
      </div>
    `;

    const filtered = bills.filter((b) => {
      if (statusFilter !== "all" && b.totals?.status !== statusFilter) return false;
      if (!query) return true;
      return (
        (b.invoiceNumber || "").toLowerCase().includes(query) ||
        (b.customerName || "").toLowerCase().includes(query) ||
        (b.customerPhone || "").toLowerCase().includes(query)
      );
    });

    const tbody = $("historyTableBody");
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No bills found matching your filter.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((b) => {
        const st = b.totals?.status || "Unpaid";
        const cls = st === "Paid" ? "status-paid" : st === "Partial" ? "status-partial" : "status-unpaid";
        return `
          <tr>
            <td><strong>${esc(b.invoiceNumber)}</strong></td>
            <td>${esc(formatDateDisplay(b.date))}</td>
            <td>
              <div>${esc(b.customerName)}</div>
              ${b.customerPhone ? `<small style="color:var(--text-muted)">${esc(b.customerPhone)}</small>` : ""}
            </td>
            <td>${esc(b.paymentMode || "Cash")}</td>
            <td class="text-right"><strong>${esc(formatMoney(b.totals?.grandTotal || 0))}</strong></td>
            <td class="text-right" style="color:${(b.totals?.balance || 0) > 0 ? "var(--danger)" : "var(--text-muted)"}">${esc(formatMoney(b.totals?.balance || 0))}</td>
            <td><span class="inv-status-pill ${cls}">${esc(st)}</span></td>
            <td class="text-right">
              <div class="toolbar-inline" style="justify-content:flex-end">
                ${st !== "Paid" ? `<button type="button" class="btn btn-secondary btn-xs" data-mark-paid="${esc(b.id)}">Mark Paid</button>` : ""}
                <button type="button" class="btn btn-secondary btn-xs" data-edit-bill="${esc(b.id)}">Open</button>
                <button type="button" class="icon-btn" data-delete-bill="${esc(b.id)}" title="Delete bill" aria-label="Delete bill">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
                </button>
              </div>
            </td>
          </tr>`;
      })
      .join("");
  }

  function exportBillsCsv() {
    if (bills.length === 0) {
      toast("No bills to export.", "error");
      return;
    }
    const header = ["Invoice No", "Date", "Customer", "Phone", "Mode", "Subtotal", "Discount", "Tax", "Grand Total", "Paid", "Balance", "Status"];
    const rows = bills.map((b) => [
      b.invoiceNumber,
      b.date,
      b.customerName,
      b.customerPhone || "",
      b.paymentMode || "",
      b.totals?.subtotal ?? 0,
      b.totals?.discountAmt ?? 0,
      b.totals?.taxAmt ?? 0,
      b.totals?.grandTotal ?? 0,
      b.totals?.paid ?? 0,
      b.totals?.balance ?? 0,
      b.totals?.status ?? "",
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\r\n");

    downloadBlob(csv, `bills-export-${todayISO()}.csv`, "text/csv;charset=utf-8");
    toast("Exported bills CSV", "success");
  }

  // Products View
  function renderProductsTable() {
    const query = ($("productSearch").value || "").trim().toLowerCase();
    $("productCountSub").textContent = `${products.length} item${products.length === 1 ? "" : "s"} saved`;

    const filtered = products.filter(
      (p) =>
        !query ||
        p.name.toLowerCase().includes(query) ||
        (p.code || "").toLowerCase().includes(query) ||
        (p.dealerName || "").toLowerCase().includes(query) ||
        (p.dealerPhone || "").toLowerCase().includes(query)
    );

    const tbody = $("productsTableBody");
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No products found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((p) => {
        const cleanTel = (p.dealerPhone || "").replace(/[^0-9+]/g, "");
        return `
        <tr>
          <td>
            <strong>${esc(p.name)}</strong>
            ${p.code ? `<br><small style="color:var(--text-muted)">${esc(p.code)}</small>` : ""}
          </td>
          <td>${esc(p.unit)}</td>
          <td class="text-right"><strong>${esc(formatMoney(p.price))}</strong></td>
          <td class="text-right">${p.tax ? esc(p.tax) + "%" : "0%"}</td>
          <td class="dealer-cell">
            ${p.dealerName ? `<div class="dealer-name-line">${esc(p.dealerName)}</div>` : ""}
            <div class="dealer-inline-row">
              <input type="tel" class="dealer-phone-input" data-dealer-phone-id="${esc(p.id)}" value="${esc(p.dealerPhone || "")}" placeholder="Enter dealer phone">
              <a class="dealer-call-btn" href="tel:${esc(cleanTel)}" title="Call dealer" aria-label="Call dealer" ${cleanTel ? "" : "hidden"}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
              </a>
            </div>
          </td>
          <td class="text-right">
            <div class="toolbar-inline" style="justify-content:flex-end;gap:6px">
              <button type="button" class="btn-edit-item" data-edit-prod="${esc(p.id)}" title="Edit item">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                <span>Edit</span>
              </button>
              <button type="button" class="icon-btn" data-delete-prod="${esc(p.id)}" title="Delete" aria-label="Delete product">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
              </button>
            </div>
          </td>
        </tr>`;
      })
      .join("");
  }

  function resetProductForm() {
    $("editProductId").value = "";
    $("productForm").reset();
    $("prodTax").value = "0";
    $("productFormTitle").textContent = "Add Product";
    $("saveProductBtn").textContent = "Save Product";
    $("cancelProductEditBtn").hidden = true;
  }

  // Settings View
  function fillSettingsForm() {
    $("setShopName").value = settings.shopName || "";
    $("setTagline").value = settings.tagline || "";
    $("setPhone").value = settings.phone || "";
    $("setEmail").value = settings.email || "";
    $("setAddress").value = settings.address || "";
    $("setTaxId").value = settings.taxId || "";
    $("setPaymentInfo").value = settings.paymentInfo || "";
    $("setCurrency").value = settings.currency || "₹";
    $("setPrefix").value = settings.prefix ?? "";
    $("setFooter").value = settings.footer || "";
  }

  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Event Binding
  function bindEvents() {
    // Auth tabs (Login / Create Profile)
    document.querySelectorAll(".auth-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        authMode = tab.dataset.authTab;
        document.querySelectorAll(".auth-tab").forEach((t) => t.classList.toggle("active", t === tab));
        $("authShopNameField").hidden = authMode !== "signup";
        $("authSubmitBtn").textContent = authMode === "signup" ? "Create Profile & Open Shop" : "Login to My Shop";
        $("authError").hidden = true;
      });
    });

    // Auth form submit (no restrictions on username or password)
    $("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = $("authUsername").value;
      const password = $("authPassword").value;
      const errEl = $("authError");
      errEl.hidden = true;

      if (!username.length) {
        errEl.textContent = "Please enter a username.";
        errEl.hidden = false;
        return;
      }
      if (!password.length) {
        errEl.textContent = "Please enter a password.";
        errEl.hidden = false;
        return;
      }

      try {
        if (authMode === "signup") {
          const shopName = $("authShopName").value.trim() || username;
          const res = await apiFetch("/api/signup", {
            method: "POST",
            body: JSON.stringify({ username, password, shopName }),
          });
          await enterAppWithSession(res.token);
          toast(`Profile created for ${res.username}`, "success");
        } else {
          const res = await apiFetch("/api/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
          });
          await enterAppWithSession(res.token);
          toast(`Welcome back, ${res.username}!`, "success");
        }
      } catch (err) {
        errEl.textContent =
          err.message === "Failed to fetch"
            ? "Backend server is not running. Start it with start_server.bat (python server.py)."
            : err.message;
        errEl.hidden = false;
      }
    });

    // Logout / Switch profile
    $("logoutBtn").addEventListener("click", async () => {
      stopLiveSync();
      try {
        await apiFetch("/api/logout", { method: "POST" });
      } catch {
        // ignore if already logged out
      }
      localStorage.removeItem(TOKEN_KEY);
      authToken = null;
      currentUser = null;
      showAuthGate();
      toast("Logged out. Choose or create a profile.");
    });

    // Change password inside Profile
    $("changePasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentUser) return;
      const newPw = $("newPasswordInput").value;
      if (!newPw.length) {
        toast("Please type a new password.", "error");
        return;
      }
      try {
        await apiFetch("/api/change-password", {
          method: "POST",
          body: JSON.stringify({ password: newPw }),
        });
        $("newPasswordInput").value = "";
        toast("Password updated in database!", "success");
      } catch (err) {
        toast(err.message || "Failed to update password.", "error");
      }
    });

    // Navigation
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Format segmented control
    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        printFormat = btn.dataset.format;
        renderPreview();
      });
    });

    // Live preview updates on bill form inputs
    [
      "invoiceNumber", "invoiceDate", "paymentMode",
      "customerName", "customerPhone", "customerAddress", "customerTaxId",
      "discountValue", "discountType", "amountPaid", "billNotes",
      "billUpiId", "billUpiAmount", "splitCash", "splitUpi", "splitCard",
      "toggleRoundOff", "toggleSplitGst", "toggleShowWords", "toggleShowQrOnBill",
    ].forEach((id) => {
      const el = $(id);
      el.addEventListener("input", renderPreview);
      el.addEventListener("change", renderPreview);
    });

    // Global [data-goto] navigation (Dashboard category cards, quick buttons)
    document.addEventListener("click", (e) => {
      const target = e.target.closest("[data-goto]");
      if (!target) return;
      switchView(target.dataset.goto);
    });

    // UPI QR image fallback when offline
    $("upiQrImg").addEventListener("error", () => {
      $("upiQrImg").hidden = true;
      $("upiQrFallback").hidden = false;
    });

    // Copy UPI ID button
    $("copyUpiBtn").addEventListener("click", async () => {
      const upiId = ($("billUpiId").value || settings.paymentInfo || "").trim();
      if (!upiId) {
        toast("Please enter a UPI ID first.", "error");
        return;
      }
      try {
        await navigator.clipboard.writeText(upiId);
        toast(`Copied ${upiId}`, "success");
      } catch {
        toast(`UPI ID: ${upiId}`);
      }
    });

    // Today Collection date filter & Open Bill button
    $("collectionDateFilter").addEventListener("change", renderTodayCollection);
    $("todayTableBody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-today-open]");
      if (!btn) return;
      const b = bills.find((x) => x.id === btn.dataset.todayOpen);
      if (b) loadBillIntoEditor(b);
    });

    // Quick add chips
    $("quickAddChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-product-id]");
      if (!btn) return;
      const prod = products.find((p) => p.id === btn.dataset.productId);
      if (prod) {
        addProductToBill(prod);
        toast(`Added ${prod.name}`);
      }
    });

    // Add blank item row
    $("addItemBtn").addEventListener("click", () => {
      currentItems.push({ name: "", qty: "", unit: "pcs", price: "", tax: "" });
      renderItemsEditor();
      renderPreview();
      const inputs = $("itemsBody").querySelectorAll(".item-name");
      if (inputs.length) inputs[inputs.length - 1].focus();
    });

    // Items table input delegation
    $("itemsBody").addEventListener("input", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const idx = Number(tr.dataset.idx);
      const field = e.target.dataset.field;
      if (!field || !currentItems[idx]) return;

      if (field === "name") {
        currentItems[idx].name = e.target.value;
        // Auto-fill from catalog if exact match
        const match = products.find((p) => p.name.toLowerCase() === e.target.value.trim().toLowerCase());
        if (match && currentItems[idx].price === 0) {
          currentItems[idx].price = Number(match.price) || 0;
          currentItems[idx].unit = match.unit || "pcs";
          currentItems[idx].tax = Number(match.tax) || 0;
          renderItemsEditor();
        }
      } else if (field === "unit") {
        currentItems[idx].unit = e.target.value;
      } else {
        currentItems[idx][field] = Number(e.target.value) || 0;
      }
      updateLineTotalsInPlace();
      renderPreview();
    });

    $("itemsBody").addEventListener("change", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const idx = Number(tr.dataset.idx);
      if (e.target.dataset.field === "unit" && currentItems[idx]) {
        currentItems[idx].unit = e.target.value;
        renderPreview();
      }
    });

    $("itemsBody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove]");
      if (!btn) return;
      const idx = Number(btn.dataset.remove);
      currentItems.splice(idx, 1);
      if (currentItems.length === 0) {
        currentItems.push({ name: "", qty: "", unit: "pcs", price: "", tax: "" });
      }
      renderItemsEditor();
      renderPreview();
    });

    // Billing actions
    $("saveBillBtn").addEventListener("click", saveCurrentBill);
    $("printBillBtn").addEventListener("click", () => window.print());
    $("markFullPaidBtn").addEventListener("click", () => {
      const t = computeTotals();
      $("amountPaid").value = String(t.grandTotal);
      if ($("paymentMode").value === "Credit") $("paymentMode").value = "Cash";
      renderPreview();
      toast("Marked as full paid");
    });

    $("resetBillBtn").addEventListener("click", () => {
      resetBillForm();
      toast("Ready for new bill");
    });

    $("newBillFromHistoryBtn").addEventListener("click", () => {
      resetBillForm();
      switchView("billing");
    });

    // History filters & actions
    $("historySearch").addEventListener("input", renderHistory);
    $("historyStatusFilter").addEventListener("change", renderHistory);
    $("exportCsvBtn").addEventListener("click", exportBillsCsv);

    $("historyTableBody").addEventListener("click", async (e) => {
      const markBtn = e.target.closest("[data-mark-paid]");
      if (markBtn) {
        const b = bills.find((x) => x.id === markBtn.dataset.markPaid);
        if (b && b.totals) {
          const updated = {
            ...b,
            amountPaid: b.totals.grandTotal,
            totals: { ...b.totals, paid: b.totals.grandTotal, balance: 0, status: "Paid" },
          };
          try {
            const res = await apiFetch(`/api/bills/${encodeURIComponent(b.id)}`, {
              method: "PUT",
              body: JSON.stringify(updated),
            });
            const idx = bills.findIndex((x) => x.id === b.id);
            if (idx >= 0) bills[idx] = res.bill;
            renderHistory();
            renderDashboard();
            toast(`${b.invoiceNumber} marked as Paid`, "success");
          } catch (err) {
            toast(err.message || "Failed to update bill.", "error");
          }
        }
        return;
      }

      const editBtn = e.target.closest("[data-edit-bill]");
      if (editBtn) {
        const b = bills.find((x) => x.id === editBtn.dataset.editBill);
        if (b) loadBillIntoEditor(b);
        return;
      }

      const delBtn = e.target.closest("[data-delete-bill]");
      if (delBtn) {
        const b = bills.find((x) => x.id === delBtn.dataset.deleteBill);
        if (!b) return;
        const ok = await confirmAction("Delete Bill?", `Delete ${b.invoiceNumber} for ${b.customerName}?`);
        if (ok) {
          try {
            await apiFetch(`/api/bills/${encodeURIComponent(b.id)}`, { method: "DELETE" });
            bills = bills.filter((x) => x.id !== b.id);
            if (editingBillId === b.id) resetBillForm();
            syncHeaderAndBadges();
            renderHistory();
            renderDashboard();
            toast(`Deleted ${b.invoiceNumber}`);
          } catch (err) {
            toast(err.message || "Failed to delete bill.", "error");
          }
        }
      }
    });

    // Product catalog
    $("productSearch").addEventListener("input", renderProductsTable);
    $("cancelProductEditBtn").addEventListener("click", resetProductForm);

    $("productForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = $("editProductId").value;
      const item = {
        id: id || uid(),
        name: $("prodName").value.trim(),
        price: Number($("prodPrice").value) || 0,
        unit: $("prodUnit").value,
        tax: Number($("prodTax").value) || 0,
        code: $("prodCode").value.trim(),
        dealerName: $("prodDealerName").value.trim(),
        dealerPhone: $("prodDealerPhone").value.trim(),
      };
      if (!item.name) return;

      try {
        if (id) {
          const res = await apiFetch(`/api/products/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(item),
          });
          const idx = products.findIndex((p) => p.id === id);
          if (idx >= 0) products[idx] = res.product;
          toast(`Updated ${item.name}`, "success");
        } else {
          const res = await apiFetch("/api/products", {
            method: "POST",
            body: JSON.stringify(item),
          });
          products.push(res.product);
          toast(`Added ${item.name}`, "success");
        }
        resetProductForm();
        renderProductsTable();
        renderQuickAdd();
        renderDashboard();
      } catch (err) {
        toast(err.message || "Failed to save product.", "error");
      }
    });

    $("productsTableBody").addEventListener("change", async (e) => {
      const phoneInput = e.target.closest("[data-dealer-phone-id]");
      if (!phoneInput) return;
      const p = products.find((x) => x.id === phoneInput.dataset.dealerPhoneId);
      if (!p) return;
      const updated = { ...p, dealerPhone: phoneInput.value.trim() };
      try {
        const res = await apiFetch(`/api/products/${encodeURIComponent(p.id)}`, {
          method: "PUT",
          body: JSON.stringify(updated),
        });
        Object.assign(p, res.product);
        const callLink = phoneInput.parentElement?.querySelector(".dealer-call-btn");
        if (callLink) {
          const cleanTel = p.dealerPhone.replace(/[^0-9+]/g, "");
          callLink.href = `tel:${cleanTel}`;
          callLink.hidden = !cleanTel;
        }
        toast(`Saved dealer contact for ${p.name}`, "success");
      } catch (err) {
        toast(err.message || "Failed to save dealer contact.", "error");
      }
    });

    $("productsTableBody").addEventListener("click", async (e) => {
      const editBtn = e.target.closest("[data-edit-prod]");
      if (editBtn) {
        const p = products.find((x) => x.id === editBtn.dataset.editProd);
        if (!p) return;
        $("editProductId").value = p.id;
        $("prodName").value = p.name;
        $("prodPrice").value = p.price;
        $("prodUnit").value = p.unit;
        $("prodTax").value = p.tax || 0;
        $("prodCode").value = p.code || "";
        $("prodDealerName").value = p.dealerName || "";
        $("prodDealerPhone").value = p.dealerPhone || "";
        $("productFormTitle").textContent = "Edit Product";
        $("saveProductBtn").textContent = "Update Product";
        $("cancelProductEditBtn").hidden = false;
        return;
      }

      const delBtn = e.target.closest("[data-delete-prod]");
      if (delBtn) {
        const p = products.find((x) => x.id === delBtn.dataset.deleteProd);
        if (!p) return;
        const ok = await confirmAction("Delete Product?", `Remove "${p.name}" from your catalog?`);
        if (ok) {
          try {
            await apiFetch(`/api/products/${encodeURIComponent(p.id)}`, { method: "DELETE" });
            products = products.filter((x) => x.id !== p.id);
            renderProductsTable();
            renderQuickAdd();
            renderDashboard();
            toast(`Removed ${p.name}`);
          } catch (err) {
            toast(err.message || "Failed to delete product.", "error");
          }
        }
      }
    });

    // Settings
    $("settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const updated = {
        shopName: $("setShopName").value.trim() || "My Shop",
        tagline: $("setTagline").value.trim(),
        phone: $("setPhone").value.trim(),
        email: $("setEmail").value.trim(),
        address: $("setAddress").value.trim(),
        taxId: $("setTaxId").value.trim(),
        paymentInfo: $("setPaymentInfo").value.trim(),
        currency: $("setCurrency").value,
        prefix: $("setPrefix").value,
        footer: $("setFooter").value.trim(),
      };
      try {
        const res = await apiFetch("/api/settings", {
          method: "PUT",
          body: JSON.stringify(updated),
        });
        settings = res.settings;
        nextSeq = Number(res.nextSeq) || nextSeq;
        syncHeaderAndBadges();
        renderQuickAdd();
        renderItemsEditor();
        renderPreview();
        renderDashboard();
        toast("Profile & settings saved!", "success");
      } catch (err) {
        toast(err.message || "Failed to save settings.", "error");
      }
    });

    // Backup export / import
    $("exportBackupBtn").addEventListener("click", () => {
      const payload = JSON.stringify({ settings, products, bills, nextSeq }, null, 2);
      downloadBlob(payload, `quickbill-backup-${todayISO()}.json`, "application/json");
      toast("Backup exported", "success");
    });

    $("importBackupInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const data = JSON.parse(String(reader.result));
          await apiFetch("/api/import", {
            method: "POST",
            body: JSON.stringify(data),
          });
          await enterAppWithSession(authToken);
          toast("Backup restored to database!", "success");
        } catch {
          toast("Invalid backup file or server error.", "error");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    // Shortcut: Ctrl+Enter saves bill
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && $("view-billing").classList.contains("active")) {
        e.preventDefault();
        saveCurrentBill();
      }
    });
  }

  // Initialize
  bindEvents();
  if (authToken) {
    enterAppWithSession(authToken).catch(() => {
      localStorage.removeItem(TOKEN_KEY);
      authToken = null;
      showAuthGate();
    });
  } else {
    showAuthGate();
  }
})();
