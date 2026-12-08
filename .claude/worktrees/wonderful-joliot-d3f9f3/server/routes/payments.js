// server/routes/payments.js — ports main.cjs's 4 payment IPC handlers to
// Express routes (get/set-payment-config, payments-request-to-pay, payments-check-status).
import express from "express";
import {
  getPaymentConfigStatus, setPaymentConfig, requestToPay, checkPaymentStatus,
} from "../lib/payments-providers.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

export function createPaymentsRouter({ requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/config-status", (req, res) => {
    res.json(getPaymentConfigStatus());
  });

  router.put("/config/:provider", requireAdmin, (req, res) => {
    try {
      setPaymentConfig(req.params.provider, req.body || {});
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/:provider/request-to-pay", async (req, res) => {
    const { phone, amount, externalId } = req.body || {};
    const result = await requestToPay(req.params.provider, phone, amount, externalId);
    res.json(result);
  });

  router.get("/:provider/status/:referenceId", async (req, res) => {
    const result = await checkPaymentStatus(req.params.provider, req.params.referenceId);
    res.json(result);
  });

  return router;
}
