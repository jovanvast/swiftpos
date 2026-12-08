// js/state.js — T-063: shared mutable state + settings/cart management
import {
  getProduct, getAllSettingsApi, DEFAULT_CATEGORIES, DEFAULT_EXPENSE_CATEGORIES,
} from "./api-client.js";

// ── Cart state ─────────────────────────────────────────────────────────────────
export const cart = new Map();
export const cartCache = new Map();
export const CART_STORAGE_KEY = "swift_pos_cart";
export let posCategoryFilter = "";
export function getPosCategoryFilter() { return posCategoryFilter; }
export function setPosCategoryFilter(v) { posCategoryFilter = v; }

// ── Pagination ─────────────────────────────────────────────────────────────────
export const paginationState = { adj: 1, po: 1, returns: 1, products: 1 };

// ── Settings ───────────────────────────────────────────────────────────────────
export let settings = {};
export function getSettings() { return settings; }
export function setSettings(v) { settings = v; }

export async function loadSettings() {
  settings = await getAllSettingsApi();
}

export function currency() { return settings.currency || "USD"; }
export function taxRate() {
  const t = Number(settings.taxRate);
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

// ── Category data accessors ────────────────────────────────────────────────────
export function productCategories() {
  const cats = settings.categories;
  return Array.isArray(cats) && cats.length ? cats : DEFAULT_CATEGORIES;
}

export function expenseCategories() {
  const cats = settings.expenseCategories;
  return Array.isArray(cats) && cats.length ? cats : DEFAULT_EXPENSE_CATEGORIES;
}

// ── Cart persistence ───────────────────────────────────────────────────────────
export function persistCart() {
  try {
    const data = [...cart.values()].map(l => ({
      productId: l.productId,
      qty: l.qty,
      lineDiscount: l.lineDiscount || { type: "none", value: 0 },
    }));
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn("persistCart failed:", err);
  }
}

export async function restoreCart() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return;
    for (const line of data) {
      if (!line?.productId) continue;
      const p = await getProduct(line.productId).catch(() => null);
      if (!p || p.quantity <= 0) continue;
      const qty = Math.min(Math.max(1, Math.floor(Number(line.qty)) || 1), p.quantity);
      cartCache.set(line.productId, p);
      cart.set(line.productId, {
        productId: line.productId,
        qty,
        lineDiscount: line.lineDiscount || { type: "none", value: 0 },
      });
    }
  } catch {
    localStorage.removeItem(CART_STORAGE_KEY);
  }
}

// ── Product form image ─────────────────────────────────────────────────────────
export let productFormImage = null;
export function getProductFormImage() { return productFormImage; }
export function setProductFormImage(v) { productFormImage = v; }

// ── Report state ───────────────────────────────────────────────────────────────
export let lastReportSales = [];
export let lastReportRange = { from: null, to: null };
export function getLastReportSales() { return lastReportSales; }
export function setLastReportSales(v) { lastReportSales = v; }
export function getLastReportRange() { return lastReportRange; }
export function setLastReportRange(v) { lastReportRange = v; }
