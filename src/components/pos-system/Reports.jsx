// src/pages/Reports/ReportsPage.jsx
import React, { useState } from "react";
import "./Reports.css";
import { logActivity } from "../api/logActivity";
import TrialBalance from "./TrialBalance";
import AccountStatement from "./AccountStatement";
import CostAnalysis from "./CostAnalysis";
import CustomerBalances from "./CustomerBalances";
import ProfitabilityReport from "./Profitability-report";
import CustomerActivityReport from "./Customeractivityreport"; // ✅ NEW
import InvoiceReport from "./InvoiceReport";
import TopCustomersReport from "./TopCustomersReport";
import AllNetPositions from "./AllNetPositions";
import LossReport from "./LossReport";
import PurchaseInvoiceReport from "./PurchaseInvoiceReport";

// ✅ Permission check helper
function hasPerm(perm) {
  if (!perm) return true;
  const token = sessionStorage.getItem("token");
  if (!token) return false;

  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    const perms = payload?.permissions || [];
    return perms.includes(perm);
  } catch {
    return false;
  }
}

const TABS = [
  {
    key: "trial-balance",
    label: "Trial Balance / ميزان المراجعة",
    perm: "reports.trialBalance",
  },
  {
    key: "account-statement",
    label: "Account Statement / كشف حساب",
    perm: "reports.accountStatement",
  },
  {
    key: "cost-analysis",
    label: "Cost Analysis / تحليل الكلفة",
    perm: "reports.costAnalysis",
  },
  {
    key: "customer-balances",
    label: "Customer Balances / أرصدة الزبائن",
    perm: "reports.customerBalances",
  },
  {
    key: "profitability",
    label: "Profitability / الربحية",
    perm: "reports.profitability",
  },
  {
    key: "customer-activity",
    label: "Customer Activity / نشاط الزبائن",
    perm: "reports.customerBalances",
  },
  {
    key: "invoice-report",
    label: "Invoice Report / تقرير الفواتير",
    perm: "invoices.view",
  },
  {
    key: "top-customers",
    label: "Top Customers / أفضل الزبائن",
    perm: "reports.topCustomers",
  },
  {
    key: "net-positions",
    label: "Net Positions / المراكز الصافية",
    perm: "reports.netPositions",
  },
  {
    key: "loss",
    label: "Loss Report / تقرير الهالك",
    perm: "reports.loss",
  },
  {
    key: "purchase-invoices",
    label: "Purchase Invoices / فواتير الشراء",
    perm: "reports.purchaseInvoices",
  },
  {
    key: "aging",
    label: "A/R Aging (soon)",
    disabled: true,
  },
];

export default function ReportsPage() {
  const visibleTabs = TABS.filter((t) => !t.perm || hasPerm(t.perm));
  const [active, setActive] = useState(() => {
    const saved = sessionStorage.getItem("reports_active_tab");
    return saved && visibleTabs.some((t) => t.key === saved) ? saved : (visibleTabs[0]?.key || "trial-balance");
  });

  const handleSetActive = (key) => {
    sessionStorage.setItem("reports_active_tab", key);
    setActive(key);
    const tab = TABS.find((t) => t.key === key);
    logActivity({
      action: 'REPORT_OPENED',
      entityType: 'Report',
      description: `Opened report: ${tab?.label || key}`,
      metadata: { reportKey: key },
    });
  };

  const noAccess =
    (active === "trial-balance"       && !hasPerm("reports.trialBalance"))      ||
    (active === "account-statement"   && !hasPerm("reports.accountStatement"))  ||
    (active === "cost-analysis"       && !hasPerm("reports.costAnalysis"))       ||
    (active === "customer-balances"   && !hasPerm("reports.customerBalances"))  ||
    (active === "profitability"       && !hasPerm("reports.profitability"))      ||
    (active === "customer-activity"   && !hasPerm("reports.customerBalances"))  ||
    (active === "invoice-report"      && !hasPerm("invoices.view"))      ||
    (active === "top-customers"       && !hasPerm("reports.topCustomers"))      ||
    (active === "net-positions"       && !hasPerm("reports.netPositions"))      ||
    (active === "loss"                && !hasPerm("reports.loss"))              ||
    (active === "purchase-invoices"   && !hasPerm("reports.purchaseInvoices"));

  return (
    <div className="reports-page">
      <div className="reports-tabs">
        {visibleTabs.map((t) => (
          <button
            key={t.key}
            className={`reports-tab ${active === t.key ? "active" : ""}`}
            onClick={() => !t.disabled && handleSetActive(t.key)}
            disabled={t.disabled}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="reports-panel">
        {active === "trial-balance"     && hasPerm("reports.trialBalance")     && <TrialBalance />}
        {active === "account-statement" && hasPerm("reports.accountStatement") && <AccountStatement />}
        {active === "cost-analysis"     && hasPerm("reports.costAnalysis")     && <CostAnalysis />}
        {active === "customer-balances" && hasPerm("reports.customerBalances") && <CustomerBalances />}
        {active === "profitability"     && hasPerm("reports.profitability")    && <ProfitabilityReport />}

        {active === "customer-activity" && hasPerm("reports.customerBalances") && <CustomerActivityReport />}
        {active === "invoice-report"    && hasPerm("invoices.view")            && <InvoiceReport />}
        {active === "top-customers"    && hasPerm("reports.topCustomers")     && <TopCustomersReport />}
        {active === "net-positions"    && hasPerm("reports.netPositions")     && <AllNetPositions />}
        {active === "loss"             && hasPerm("reports.loss")             && <LossReport />}
        {active === "purchase-invoices" && hasPerm("reports.purchaseInvoices") && <PurchaseInvoiceReport />}

        {noAccess && (
          <div className="reports-no-access">
            <p>🔒 You don't have permission to view this report.</p>
          </div>
        )}

        {active === "aging" && (
          <div className="reports-coming-soon">
            <p>Coming soon…</p>
          </div>
        )}
      </div>
    </div>
  );
}