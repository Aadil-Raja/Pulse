
const L = (ar, en) => ({ ar, en });

const C = {
    number: { field: "name", label: L("الرقم", "Number"), type: "text" },
    invDate: { field: "invoice_date", label: L("التاريخ", "Date"), type: "date" },
    dueDate: { field: "invoice_date_due", label: L("تاريخ الاستحقاق", "Due date"), type: "date" },
    customer: { field: "partner_id", label: L("العميل", "Customer"), type: "m2o" },
    vendor: { field: "partner_id", label: L("المورد", "Vendor"), type: "m2o" },
    vat: { related: ["partner_id", "res.partner", "vat"], label: L("الرقم الضريبي", "VAT number"), type: "text" },
    salesperson: { field: "invoice_user_id", label: L("المندوب", "Salesperson"), type: "m2o" },
    vendorRef: { field: "ref", label: L("رقم فاتورة المورد", "Vendor reference"), type: "text" },
    untaxed: { field: "amount_untaxed_signed", label: L("الإجمالي قبل الضريبة", "Untaxed amount"), type: "num", abs: true },
    tax: { field: "amount_tax_signed", label: L("الضريبة", "VAT"), type: "num", abs: true },
    total: { field: "amount_total_signed", label: L("الإجمالي", "Total"), type: "num", abs: true },
    residual: { field: "amount_residual_signed", label: L("المتبقي", "Amount due"), type: "num", abs: true },
    payState: { field: "payment_state", label: L("حالة السداد", "Payment status"), type: "sel" },
};
const invoiceCols = (party) => [C.number, C.invDate, C.dueDate, party === "customer" ? C.customer : C.vendor,
    ...(party === "customer" ? [C.salesperson] : [C.vendorRef]), C.untaxed, C.tax, C.total, C.residual, C.payState];
const taxCols = (party) => [C.number, C.invDate, party === "customer" ? C.customer : C.vendor, C.vat,
    ...(party === "customer" ? [] : [C.vendorRef]), C.untaxed, C.tax, C.total];

const G = {
    partner: { key: "partner_id", label: L("الشريك", "Partner") },
    customer: { key: "partner_id", label: L("العميل", "Customer") },
    vendor: { key: "partner_id", label: L("المورد", "Vendor") },
    product: { key: "product_id", label: L("المنتج", "Product") },
    salesperson: { key: "user_id", label: L("المندوب", "Salesperson") },
    invSalesperson: { key: "invoice_user_id", label: L("المندوب", "Salesperson") },
    buyer: { key: "user_id", label: L("المشتري (المسؤول)", "Buyer") },
    journal: { key: "journal_id", label: L("دفتر اليومية", "Journal") },
    account: { key: "account_id", label: L("الحساب", "Account") },
    location: { key: "location_id", label: L("الموقع", "Location") },
    destination: { key: "location_dest_id", label: L("الوجهة", "Destination") },
    pickingType: { key: "picking_type_id", label: L("نوع العملية", "Operation type") },
    team: { key: "team_id", label: L("فريق المبيعات", "Sales team") },
    state: { key: "state", label: L("الحالة", "Status") },
    payState: { key: "payment_state", label: L("حالة السداد", "Payment status") },
    lot: { key: "lot_id", label: L("رقم التشغيلة / التسلسل", "Lot / serial number") },
    move: { key: "move_id", label: L("القيد", "Journal entry") },
    month: (f) => ({ key: `${f}:month`, label: L("الشهر", "Month") }),
    quarter: (f) => ({ key: `${f}:quarter`, label: L("الربع", "Quarter") }),
    day: (f) => ({ key: `${f}:day`, label: L("اليوم", "Day") }),
    categ: (f) => ({ key: f, label: L("فئة المنتج", "Product category") }),
};

const invoiceDocs = (key, name, desc, icon, moveType, party, extra = {}) => ({
    key, name, desc, icon, kind: "docs", model: "account.move", dateField: "invoice_date",
    domain: [["move_type", "=", moveType], ["state", "=", "posted"]],
    columns: invoiceCols(party), partner: "partner_id",
    groupbys: [party === "customer" ? G.customer : G.vendor, ...(party === "customer" ? [G.invSalesperson] : []),
        G.payState, G.month("invoice_date")],
    order: "invoice_date desc, name desc", ...extra,
});
const taxDocs = (key, name, desc, icon, moveType, party) => ({
    key, name, desc, icon, kind: "docs", model: "account.move", dateField: "invoice_date", period: "last_quarter",
    domain: [["move_type", "=", moveType], ["state", "=", "posted"]],
    columns: taxCols(party), partner: "partner_id",
    groupbys: [party === "customer" ? G.customer : G.vendor, G.month("invoice_date")],
    order: "invoice_date, name",
});
const invoiceAnalysis = (key, name, desc, icon, types, party, groupby, sign) => ({
    key, name, desc, icon, kind: "analysis", model: "account.invoice.report", dateField: "invoice_date",
    domain: [["move_type", "in", types], ["state", "=", "posted"]],
    measures: [
        { field: "quantity", label: L("الكمية", "Quantity"), type: "qty", sign },
        { field: "price_subtotal", label: L("المبلغ قبل الضريبة", "Untaxed amount"), type: "num", sign },
        { field: "price_total", label: L("المبلغ شامل الضريبة", "Total"), type: "num", sign },
        ...(party === "customer" ? [{ field: "price_margin", label: L("الهامش", "Margin"), type: "num" }] : []),
    ],
    groupbys: [party === "customer" ? G.customer : G.vendor, G.product, G.categ("product_categ_id"),
        ...(party === "customer" ? [G.invSalesperson] : []), G.month("invoice_date"), G.quarter("invoice_date")],
    groupby, partner: "partner_id", product: "product_id",
});

const saleAnalysis = (key, name, desc, icon, groupby) => ({
    key, name, desc, icon, kind: "analysis", model: "sale.report", requires: ["sale.order"],
    dateField: "date", datetime: true, domain: [["state", "=", "sale"]],
    measures: [
        { field: "product_uom_qty", label: L("الكمية المطلوبة", "Ordered quantity"), type: "qty" },
        { field: "qty_delivered", label: L("الكمية المسلّمة", "Delivered quantity"), type: "qty" },
        { field: "qty_invoiced", label: L("الكمية المفوترة", "Invoiced quantity"), type: "qty" },
        { field: "price_subtotal", label: L("المبلغ قبل الضريبة", "Untaxed amount"), type: "num" },
        { field: "price_total", label: L("الصافي شامل الضريبة", "Net incl. VAT"), type: "num" },
    ],
    groupbys: [G.customer, G.product, G.categ("categ_id"), G.salesperson, G.team, G.month("date"), G.quarter("date")],
    groupby, partner: "partner_id", product: "product_id",
});
const purchaseAnalysis = (key, name, desc, icon, groupby) => ({
    key, name, desc, icon, kind: "analysis", model: "purchase.report", requires: ["purchase.order"],
    dateField: "date_order", datetime: true, domain: [["state", "in", ["purchase", "done"]]],
    measures: [
        { field: "qty_ordered", label: L("الكمية المطلوبة", "Ordered quantity"), type: "qty" },
        { field: "qty_received", label: L("الكمية المستلمة", "Received quantity"), type: "qty" },
        { field: "qty_billed", label: L("الكمية المفوترة", "Billed quantity"), type: "qty" },
        { field: "untaxed_total", label: L("المبلغ قبل الضريبة", "Untaxed amount"), type: "num" },
        { field: "price_total", label: L("الصافي شامل الضريبة", "Net incl. VAT"), type: "num" },
    ],
    groupbys: [G.vendor, G.product, G.categ("category_id"), G.buyer, G.month("date_order"), G.quarter("date_order")],
    groupby, partner: "partner_id", product: "product_id",
});


const POS_DONE = [["state", "in", ["paid", "done"]]];
G.posConfig = { key: "config_id", label: L("نقطة البيع (الفرع)", "Point of sale (branch)") };
G.posSession = { key: "session_id", label: L("الجلسة", "Session") };
G.cashier = { key: "user_id", label: L("الكاشير", "Cashier") };
G.payMethod = { key: "payment_method_id", label: L("طريقة الدفع", "Payment method") };
const posAnalysis = (key, name, desc, icon, groupby, extra = {}) => ({
    key, name, desc, icon, kind: "analysis", model: "report.pos.order", requires: ["pos.order"],
    dateField: "date", datetime: true, domain: [["state", "in", ["paid", "done"]]],
    measures: [
        { field: "product_qty", label: L("الكمية", "Quantity"), type: "qty" },
        { field: "price_sub_total", label: L("المبلغ قبل الخصم", "Amount before discount"), type: "num" },
        { field: "price_total", label: L("الصافي شامل الضريبة", "Net incl. VAT"), type: "num" },
        { field: "total_discount", label: L("الخصومات", "Discounts"), type: "num" },
        { field: "margin", label: L("الهامش", "Margin"), type: "num" },
    ],
    groupbys: [G.product, G.categ("product_categ_id"), G.posConfig, G.cashier, G.posSession, G.customer, G.day("date"), G.month("date")],
    groupby, partner: "partner_id", product: "product_id", ...extra,
});
const posOrderCols = [
    { field: "name", label: L("الطلب", "Order"), type: "text" },
    { field: "date_order", label: L("التاريخ", "Date"), type: "date" },
    { field: "config_id", label: L("نقطة البيع", "Point of sale"), type: "m2o" },
    { field: "user_id", label: L("الكاشير", "Cashier"), type: "m2o" },
    { field: "partner_id", label: L("العميل", "Customer"), type: "m2o" },
    { field: "amount_tax", label: L("الضريبة", "VAT"), type: "num" },
    { field: "amount_total", label: L("الإجمالي", "Total"), type: "num" },
    { field: "state", label: L("الحالة", "Status"), type: "sel" },
];
const posDocs = (key, name, desc, icon, domain) => ({
    key, name, desc, icon, kind: "docs", model: "pos.order", requires: ["pos.order"],
    dateField: "date_order", datetime: true, domain, partner: "partner_id",
    columns: posOrderCols, groupbys: [G.posConfig, G.cashier, G.posSession, G.day("date_order"), G.month("date_order")],
    order: "date_order desc, id desc",
});

const orderCols = (party) => [
    { field: "name", label: L("الرقم", "Number"), type: "text" },
    { field: "date_order", label: L("التاريخ", "Date"), type: "date" },
    { field: "partner_id", label: party === "customer" ? L("العميل", "Customer") : L("المورد", "Vendor"), type: "m2o" },
    { field: "user_id", label: party === "customer" ? L("المندوب", "Salesperson") : L("المشتري (المسؤول)", "Buyer"), type: "m2o" },
    { field: "amount_untaxed", label: L("الإجمالي قبل الضريبة", "Untaxed amount"), type: "num" },
    { field: "amount_total", label: L("الإجمالي", "Total"), type: "num" },
];
const saleDocs = (key, name, desc, icon, domain, extraCols = [], requiresFields = []) => ({
    key, name, desc, icon, kind: "docs", model: "sale.order", requires: ["sale.order"], requiresFields,
    dateField: "date_order", datetime: true, domain, partner: "partner_id",
    columns: [...orderCols("customer"), ...extraCols],
    groupbys: [G.customer, G.salesperson, G.month("date_order")], order: "date_order desc, id desc",
});
const purchaseDocs = (key, name, desc, icon, domain, extraCols = [], requiresFields = []) => ({
    key, name, desc, icon, kind: "docs", model: "purchase.order", requires: ["purchase.order"], requiresFields,
    dateField: "date_order", datetime: true, domain, partner: "partner_id",
    columns: [...orderCols("vendor"), ...extraCols],
    groupbys: [G.vendor, G.buyer, G.month("date_order")], order: "date_order desc, id desc",
});
const pickingDocs = (key, name, desc, icon, code) => ({
    key, name, desc, icon, kind: "docs", model: "stock.picking", requires: ["stock.picking"],
    dateField: "scheduled_date", datetime: true, domain: [["picking_type_code", "=", code], ["state", "!=", "cancel"]],
    partner: "partner_id", product: "product_id",
    columns: [
        { field: "name", label: L("المرجع", "Reference"), type: "text" },
        { field: "scheduled_date", label: L("التاريخ المجدول", "Scheduled date"), type: "date" },
        { field: "date_done", label: L("تاريخ التنفيذ", "Done on"), type: "date" },
        { field: "partner_id", label: L("الشريك", "Partner"), type: "m2o" },
        { field: "origin", label: L("المستند المصدر", "Source document"), type: "text" },
        { field: "location_id", label: L("من", "From"), type: "m2o" },
        { field: "location_dest_id", label: L("إلى", "To"), type: "m2o" },
        { field: "state", label: L("الحالة", "Status"), type: "sel" },
    ],
    groupbys: [G.partner, G.state, G.month("scheduled_date")], order: "scheduled_date desc, id desc",
});
const paymentDocs = (key, name, desc, icon, paymentType, partnerType) => ({
    key, name, desc, icon, kind: "docs", model: "account.payment", dateField: "date",
    domain: [["payment_type", "=", paymentType], ["partner_type", "=", partnerType], ["state", "in", ["in_process", "paid"]]],
    partner: "partner_id",
    columns: [
        { field: "name", label: L("الرقم", "Number"), type: "text" },
        { field: "date", label: L("التاريخ", "Date"), type: "date" },
        { field: "partner_id", label: partnerType === "customer" ? L("العميل", "Customer") : L("المورد", "Vendor"), type: "m2o" },
        { field: "journal_id", label: L("الخزينة / البنك", "Cash / bank"), type: "m2o" },
        { field: "payment_method_line_id", label: L("طريقة الدفع", "Payment method"), type: "m2o" },
        { field: "ref", label: L("البيان", "Memo"), type: "text" },
        { field: "amount_company_currency_signed", label: L("المبلغ", "Amount"), type: "num", abs: true },
    ],
    groupbys: [partnerType === "customer" ? G.customer : G.vendor, G.journal, G.month("date")], order: "date desc, id desc",
});

const AGED_RECEIVABLE = { key: "aged_receivable", name: L("أعمار ديون العملاء", "Aged receivables"), desc: L("المبالغ المستحقة على العملاء موزّعة حسب مدة التأخير", "Amounts due from customers by days overdue"), icon: "fa-hourglass-end", kind: "aged", accountType: "asset_receivable", dateMode: "upto", period: "today", partner: "partner_id", partnerLabel: L("العميل", "Customer") };
const AGED_PAYABLE = { key: "aged_payable", name: L("أعمار ديون الموردين", "Aged payables"), desc: L("المبالغ المستحقة للموردين موزّعة حسب مدة التأخير", "Amounts due to vendors by days overdue"), icon: "fa-hourglass-start", kind: "aged", accountType: "liability_payable", dateMode: "upto", period: "today", partner: "partner_id", partnerLabel: L("المورد", "Vendor") };

const mrpCols = [
    { field: "name", label: L("أمر التصنيع", "Manufacturing order"), type: "text" },
    { field: "product_id", label: L("المنتج", "Product"), type: "m2o" },
    { field: "product_qty", label: L("الكمية", "Quantity"), type: "qty" },
    { field: "date_start", label: L("البداية", "Start"), type: "date" },
    { field: "date_finished", label: L("النهاية", "End"), type: "date" },
    { field: "user_id", label: L("المسؤول", "Responsible"), type: "m2o" },
    { field: "origin", label: L("المصدر", "Source"), type: "text" },
    { field: "state", label: L("الحالة", "Status"), type: "sel" },
];
const GM = {
    product: { key: "product_id", label: L("المنتج", "Product") },
    responsible: { key: "user_id", label: L("المسؤول", "Responsible") },
    state: { key: "state", label: L("الحالة", "Status") },
    bom: { key: "bom_id", label: L("قائمة المواد", "Bill of materials") },
    workcenter: { key: "workcenter_id", label: L("مركز العمل", "Work center") },
    production: { key: "production_id", label: L("أمر التصنيع", "Manufacturing order") },
    rawProduction: { key: "raw_material_production_id", label: L("أمر التصنيع", "Manufacturing order") },
};
const mrpDocs = (key, name, desc, icon, domain, extra = {}) => ({
    key, name, desc, icon, kind: "docs", model: "mrp.production", requires: ["mrp.production"],
    dateField: "date_start", datetime: true, domain, product: "product_id", columns: mrpCols,
    groupbys: [GM.product, GM.responsible, GM.state, G.month("date_start")], order: "date_start desc, id desc", ...extra,
});
const MRP_SECTION = {
    key: "mrp", icon: "fa-industry", color: "#5F3DC4", name: L("التصنيع", "Manufacturing"), requires: ["mrp.production"],
    reports: [
        mrpDocs("mrp_orders", L("أوامر التصنيع", "Manufacturing orders"), L("كل أوامر التصنيع بالمنتج والكمية والمسؤول والحالة", "All manufacturing orders with product, quantity, responsible and status"), "fa-industry", [["state", "!=", "cancel"]]),
        mrpDocs("mrp_done", L("أوامر التصنيع المنتهية", "Finished manufacturing orders"), L("الأوامر المنتهية في الفترة حسب تاريخ الانتهاء", "Orders finished in the period, by end date"), "fa-check-circle", [["state", "=", "done"]], { dateField: "date_finished", order: "date_finished desc, id desc" }),
        mrpDocs("mrp_open", L("أوامر التصنيع الجارية", "Open manufacturing orders"), L("الأوامر المؤكدة أو الجارية أو التي تنتظر الإغلاق", "Orders confirmed, in progress or to close"), "fa-spinner", [["state", "in", ["confirmed", "progress", "to_close"]]], { dateMode: "upto", period: "today" }),
        mrpDocs("mrp_late", L("أوامر التصنيع المتأخرة", "Late manufacturing orders"), L("الأوامر غير المنتهية التي تجاوزت موعدها النهائي", "Orders not finished after their deadline"), "fa-clock-o", [["state", "in", ["confirmed", "progress", "to_close"]], ["date_deadline", "!=", false]], { dateField: "date_deadline", dateMode: "upto", period: "today", order: "date_deadline, id" }),
        { key: "mrp_produced", name: L("الإنتاج حسب المنتج", "Production by product"), desc: L("الكميات المنتجة فعلياً لكل منتج في الفترة", "Quantities actually produced per product in the period"), icon: "fa-cube", kind: "analysis", model: "stock.move", requires: ["mrp.production"], dateField: "date", datetime: true, domain: [["production_id", "!=", false], ["state", "=", "done"]], measures: [{ field: "quantity", label: L("الكمية المنتجة", "Quantity produced"), type: "qty" }], groupbys: [G.product, GM.production, G.month("date")], groupby: "product_id", product: "product_id" },
        { key: "mrp_monthly", name: L("الإنتاج الشهري", "Monthly production"), desc: L("الكميات المنتجة شهراً بشهر", "Quantities produced month by month"), icon: "fa-bar-chart", kind: "analysis", model: "stock.move", requires: ["mrp.production"], dateField: "date", datetime: true, domain: [["production_id", "!=", false], ["state", "=", "done"]], measures: [{ field: "quantity", label: L("الكمية المنتجة", "Quantity produced"), type: "qty" }], groupbys: [G.month("date"), G.product], groupby: "date:month", product: "product_id" },
        { key: "mrp_components", name: L("استهلاك المكونات", "Component consumption"), desc: L("المواد المستهلكة في التصنيع لكل مكون، مع التفصيل حسب أمر التصنيع", "Materials consumed by manufacturing per component, detailed by order"), icon: "fa-cubes", kind: "analysis", model: "stock.move", requires: ["mrp.production"], dateField: "date", datetime: true, domain: [["raw_material_production_id", "!=", false], ["state", "=", "done"]], measures: [{ field: "quantity", label: L("الكمية المستهلكة", "Quantity consumed"), type: "qty" }], groupbys: [G.product, GM.rawProduction, G.month("date")], groupby: "product_id", product: "product_id" },
        { key: "mrp_by_responsible", name: L("أوامر التصنيع حسب المسؤول", "Manufacturing orders by responsible"), desc: L("عدد الأوامر والكميات المخططة لكل مسؤول", "Number of orders and planned quantities per responsible"), icon: "fa-user", kind: "analysis", model: "mrp.production", requires: ["mrp.production"], dateField: "date_start", datetime: true, domain: [["state", "!=", "cancel"]], measures: [{ field: "product_qty", label: L("الكمية المخططة", "Planned quantity"), type: "qty" }], groupbys: [GM.responsible, GM.product, GM.state, G.month("date_start")], groupby: "user_id", product: "product_id" },
        { key: "mrp_by_state", name: L("أوامر التصنيع حسب الحالة", "Manufacturing orders by status"), desc: L("الأوامر والكميات في كل حالة", "Orders and quantities in each status"), icon: "fa-tasks", kind: "analysis", model: "mrp.production", requires: ["mrp.production"], dateField: "date_start", datetime: true, domain: [], measures: [{ field: "product_qty", label: L("الكمية المخططة", "Planned quantity"), type: "qty" }], groupbys: [GM.state, GM.product, GM.responsible], groupby: "state", product: "product_id" },
        { key: "mrp_workcenters", name: L("أوقات مراكز العمل", "Work center times"), desc: L("الوقت المتوقع والفعلي (بالدقائق) لكل مركز عمل", "Expected and real time (minutes) per work center"), icon: "fa-cogs", kind: "analysis", model: "mrp.workorder", requires: ["mrp.production"], dateField: "date_start", datetime: true, domain: [["state", "=", "done"]], measures: [{ field: "duration_expected", label: L("الوقت المتوقع (د)", "Expected (min)"), type: "qty" }, { field: "duration", label: L("الوقت الفعلي (د)", "Real (min)"), type: "qty" }], groupbys: [GM.workcenter, GM.production, G.month("date_start")], groupby: "workcenter_id" },
        { key: "mrp_scrap", name: L("التالف في التصنيع", "Manufacturing scrap"), desc: L("الكميات التالفة من أوامر التصنيع لكل منتج", "Quantities scrapped from manufacturing orders per product"), icon: "fa-trash", kind: "analysis", model: "stock.scrap", requires: ["mrp.production", "stock.scrap"], dateField: "date_done", datetime: true, domain: [["production_id", "!=", false], ["state", "=", "done"]], measures: [{ field: "scrap_qty", label: L("الكمية التالفة", "Scrapped quantity"), type: "qty" }], groupbys: [G.product, GM.production, G.month("date_done")], groupby: "product_id", product: "product_id" },
        { key: "mrp_scrap_moves", name: L("التالف", "Scrap"), desc: L("الكميات التالفة لكل منتج", "Quantities scrapped per product"), icon: "fa-trash", kind: "analysis", model: "stock.move", requires: ["mrp.production"], requiresFields: ["is_scrap"], dateField: "date", datetime: true, domain: [["is_scrap", "=", true], ["state", "=", "done"]], measures: [{ field: "quantity", label: L("الكمية التالفة", "Scrapped quantity"), type: "qty" }], groupbys: [G.product, G.month("date")], groupby: "product_id", product: "product_id" },
    ],
};

const BY_SECTION = [
    MRP_SECTION,
    {
        key: "tax", icon: "fa-percent", color: "#1971C2", name: L("تقرير الضريبة", "VAT report"),
        reports: [
            taxDocs("tax_sales", L("فواتير المبيعات", "Sales invoices"), L("فواتير المبيعات المرحّلة بالرقم الضريبي للعميل والضريبة", "Posted sales invoices with the customer's VAT number and VAT"), "fa-file-text-o", "out_invoice", "customer"),
            taxDocs("tax_sales_refunds", L("مرتجع المبيعات", "Sales returns"), L("الإشعارات الدائنة للعملاء وضريبتها", "Customer credit notes and their VAT"), "fa-undo", "out_refund", "customer"),
            taxDocs("tax_purchases", L("فواتير المشتريات", "Purchase invoices"), L("فواتير الموردين المرحّلة بالرقم الضريبي للمورد والضريبة", "Posted vendor bills with the vendor's VAT number and VAT"), "fa-file-text", "in_invoice", "vendor"),
            taxDocs("tax_purchase_refunds", L("مرتجع المشتريات", "Purchase returns"), L("الإشعارات الدائنة من الموردين وضريبتها", "Vendor credit notes and their VAT"), "fa-reply", "in_refund", "vendor"),
            { key: "tax_return", name: L("تقرير ضريبة القيمة المضافة", "VAT return"), desc: L("إقرار ضريبة القيمة المضافة بنفس جدول بوابة هيئة الزكاة والضريبة والجمارك (البنود 1–16)", "VAT return in the same table as the ZATCA portal (lines 1–16)"), icon: "fa-university", kind: "zatca", period: "last_quarter" },
            { key: "vat_summary", name: L("ملخص الإقرارات الضريبية", "VAT returns summary"), desc: L("كل ربع: المبيعات والمشتريات وضريبتها وصافي الضريبة المستحقة أو المستردة وآخر موعد للتقديم", "Each quarter: sales, purchases, their VAT, the net VAT due or claimed and the filing deadline"), icon: "fa-calendar", kind: "vat_summary", period: "this_year" },
        ],
    },
    {
        key: "sales", icon: "fa-line-chart", color: "#E8590C", name: L("المبيعات", "Sales"), requires: ["sale.order"],
        reports: [
            saleDocs("quotations", L("عروض الأسعار", "Quotations"), L("عروض الأسعار التي لم تتحول إلى أوامر بيع", "Quotations not confirmed yet"), "fa-file-o", [["state", "in", ["draft", "sent"]]], [{ field: "validity_date", label: L("صالح حتى", "Valid until"), type: "date" }, { field: "state", label: L("الحالة", "Status"), type: "sel" }]),
            saleDocs("sale_orders", L("أوامر البيع", "Sales orders"), L("أوامر البيع المؤكدة مع حالة التسليم والفوترة", "Confirmed sales orders with delivery and invoicing status"), "fa-shopping-cart", [["state", "=", "sale"]], [{ field: "delivery_status", label: L("التسليم", "Delivery"), type: "sel", optional: true }, { field: "invoice_status", label: L("الفوترة", "Invoicing"), type: "sel" }]),
            saleDocs("sale_to_invoice", L("أوامر بيع بانتظار الفوترة", "Orders to invoice"), L("أوامر البيع التي فيها كميات لم تُفوتر", "Sales orders with quantities to invoice"), "fa-hourglass-half", [["state", "=", "sale"], ["invoice_status", "=", "to invoice"]]),
            saleDocs("sale_to_deliver", L("أوامر بيع لم تُسلّم بالكامل", "Orders not fully delivered"), L("أوامر البيع التي لم تُسلّم كل كمياتها", "Sales orders not fully delivered"), "fa-truck", [["state", "=", "sale"], ["delivery_status", "in", ["pending", "partial", false]]], [{ field: "delivery_status", label: L("التسليم", "Delivery"), type: "sel" }], ["delivery_status"]),
            saleAnalysis("sales_by_customer", L("المبيعات حسب العميل", "Sales by customer"), L("كميات ومبالغ أوامر البيع لكل عميل", "Quantities and amounts of sales orders per customer"), "fa-users", "partner_id"),
            saleAnalysis("sales_by_product", L("المبيعات حسب المنتج", "Sales by product"), L("الكميات المطلوبة والمسلّمة والمفوترة لكل منتج", "Ordered, delivered and invoiced quantities per product"), "fa-cube", "product_id"),
            saleAnalysis("sales_by_category", L("المبيعات حسب فئة المنتج", "Sales by product category"), L("المبيعات مجمّعة حسب فئات المنتجات", "Sales grouped by product category"), "fa-sitemap", "categ_id"),
            saleAnalysis("sales_by_salesperson", L("المبيعات حسب المندوب", "Sales by salesperson"), L("أداء كل مندوب في أوامر البيع", "Sales orders per salesperson"), "fa-user", "user_id"),
            saleAnalysis("sales_by_month", L("المبيعات الشهرية", "Monthly sales"), L("المبيعات شهراً بشهر", "Sales month by month"), "fa-calendar", "date:month"),
        ],
    },
    {
        key: "purchases", icon: "fa-shopping-bag", color: "#5F3DC4", name: L("المشتريات", "Purchases"), requires: ["purchase.order"],
        reports: [
            purchaseDocs("rfqs", L("طلبات عروض الأسعار", "Requests for quotation"), L("طلبات الشراء التي لم تتأكد", "Purchase requests not confirmed yet"), "fa-file-o", [["state", "in", ["draft", "sent", "to approve"]]], [{ field: "state", label: L("الحالة", "Status"), type: "sel" }]),
            purchaseDocs("purchase_orders", L("أوامر الشراء", "Purchase orders"), L("أوامر الشراء المؤكدة مع حالة الاستلام والفوترة", "Confirmed purchase orders with receipt and billing status"), "fa-shopping-bag", [["state", "in", ["purchase", "done"]]], [{ field: "receipt_status", label: L("الاستلام", "Receipt"), type: "sel", optional: true }, { field: "invoice_status", label: L("الفوترة", "Billing"), type: "sel" }]),
            purchaseDocs("po_to_bill", L("أوامر شراء بانتظار الفاتورة", "Orders to bill"), L("أوامر الشراء التي لم تصل فواتيرها", "Purchase orders waiting for bills"), "fa-hourglass-half", [["state", "in", ["purchase", "done"]], ["invoice_status", "=", "to invoice"]]),
            purchaseDocs("po_to_receive", L("أوامر شراء لم تُستلم بالكامل", "Orders not fully received"), L("أوامر الشراء التي لم تُستلم كل كمياتها", "Purchase orders not fully received"), "fa-truck", [["state", "in", ["purchase", "done"]], ["receipt_status", "in", ["pending", "partial", false]]], [{ field: "receipt_status", label: L("الاستلام", "Receipt"), type: "sel" }], ["receipt_status"]),
            purchaseAnalysis("purchases_by_vendor", L("المشتريات حسب المورد", "Purchases by vendor"), L("كميات ومبالغ أوامر الشراء لكل مورد", "Quantities and amounts of purchase orders per vendor"), "fa-building", "partner_id"),
            purchaseAnalysis("purchases_by_product", L("المشتريات حسب المنتج", "Purchases by product"), L("الكميات المطلوبة والمستلمة والمفوترة لكل منتج", "Ordered, received and billed quantities per product"), "fa-cube", "product_id"),
            purchaseAnalysis("purchases_by_category", L("المشتريات حسب فئة المنتج", "Purchases by product category"), L("المشتريات مجمّعة حسب فئات المنتجات", "Purchases grouped by product category"), "fa-sitemap", "category_id"),
            purchaseAnalysis("purchases_by_month", L("المشتريات الشهرية", "Monthly purchases"), L("المشتريات شهراً بشهر", "Purchases month by month"), "fa-calendar", "date_order:month"),
        ],
    },
    {
        key: "pos", icon: "fa-desktop", color: "#4C6EF5", name: L("نقاط البيع", "Point of sale"), requires: ["pos.order"],
        reports: [
            posDocs("pos_orders", L("طلبات نقاط البيع", "Point of sale orders"), L("كل الطلبات المدفوعة بالفرع والكاشير والعميل والمبلغ", "All paid orders with branch, cashier, customer and amount"), "fa-shopping-cart", POS_DONE),
            posDocs("pos_refunds", L("مرتجعات نقاط البيع", "Point of sale returns"), L("الطلبات المرتجعة من الكاشير", "Orders returned at the register"), "fa-undo", [["state", "in", ["paid", "done"]], ["is_refund", "=", true]]),
            { key: "pos_sessions", name: L("جلسات الكاشير", "Register sessions"), desc: L("كل جلسة: الفرع والكاشير ووقت الفتح والإغلاق والحالة", "Each session: branch, cashier, opening and closing time, status"), icon: "fa-clock-o", kind: "docs", model: "pos.session", requires: ["pos.order"], dateField: "start_at", datetime: true, domain: [], columns: [{ field: "name", label: L("الجلسة", "Session"), type: "text" }, { field: "config_id", label: L("نقطة البيع", "Point of sale"), type: "m2o" }, { field: "user_id", label: L("الكاشير", "Cashier"), type: "m2o" }, { field: "start_at", label: L("الفتح", "Opened"), type: "date" }, { field: "stop_at", label: L("الإغلاق", "Closed"), type: "date" }, { field: "state", label: L("الحالة", "Status"), type: "sel" }], groupbys: [G.posConfig, G.cashier, G.month("start_at")], order: "start_at desc, id desc" },
            { key: "pos_by_payment", name: L("المبيعات حسب طريقة الدفع", "Sales by payment method"), desc: L("المبالغ المقبوضة نقداً وبالشبكة وغيرها لكل فرع", "Amounts received in cash, by card and others, per branch"), icon: "fa-credit-card", kind: "analysis", model: "pos.payment", requires: ["pos.order"], dateField: "payment_date", datetime: true, domain: [["pos_order_id.state", "in", ["paid", "done"]]], measures: [{ field: "amount", label: L("المبلغ", "Amount"), type: "num" }], groupbys: [G.payMethod, G.posSession, G.day("payment_date"), G.month("payment_date")], groupby: "payment_method_id" },
            posAnalysis("pos_daily", L("المبيعات اليومية", "Daily sales"), L("مبيعات كل يوم: الكميات والمبالغ والخصومات والهامش", "Sales of each day: quantities, amounts, discounts and margin"), "fa-calendar", "date:day"),
            posAnalysis("pos_by_product", L("المبيعات حسب المنتج", "Sales by product"), L("الكميات والمبالغ والهامش لكل منتج", "Quantities, amounts and margin per product"), "fa-cube", "product_id"),
            posAnalysis("pos_by_category", L("المبيعات حسب فئة المنتج", "Sales by product category"), L("المبيعات مجمّعة حسب فئات المنتجات", "Sales grouped by product category"), "fa-sitemap", "product_categ_id"),
            posAnalysis("pos_by_config", L("المبيعات حسب الفرع", "Sales by branch"), L("مبيعات كل نقطة بيع", "Sales of each point of sale"), "fa-building", "config_id"),
            posAnalysis("pos_by_cashier", L("المبيعات حسب الكاشير", "Sales by cashier"), L("مبيعات وخصومات كل كاشير", "Sales and discounts of each cashier"), "fa-user", "user_id"),
            posAnalysis("pos_by_customer", L("المبيعات حسب العميل", "Sales by customer"), L("أكثر العملاء شراءً من نقاط البيع", "Customers who buy the most at the register"), "fa-users", "partner_id"),
            posAnalysis("pos_by_session", L("المبيعات حسب الجلسة", "Sales by session"), L("مبيعات وخصومات وهامش كل جلسة كاشير", "Sales, discounts and margin of each register session"), "fa-clock-o", "session_id"),
            posAnalysis("pos_monthly", L("المبيعات الشهرية", "Monthly sales"), L("مبيعات نقاط البيع شهراً بشهر", "Point of sale sales month by month"), "fa-bar-chart", "date:month"),
            posAnalysis("pos_discounts", L("الخصومات", "Discounts"), L("الخصومات الممنوحة في نقاط البيع حسب الكاشير والمنتج", "Discounts given at the register, by cashier and product"), "fa-percent", "user_id", { domain: [["state", "in", ["paid", "done"]], ["total_discount", "!=", 0]] }),
        ],
    },
    {
        key: "sales_invoices", icon: "fa-file-text-o", color: "#2B8A3E", name: L("فواتير المبيعات", "Sales invoices"),
        reports: [
            invoiceDocs("sales_invoices", L("تقرير فواتير المبيعات", "Sales invoices report"), L("كل فواتير المبيعات المرحّلة بالمبالغ والمتبقي وحالة السداد", "All posted sales invoices with amounts, amount due and payment status"), "fa-file-text-o", "out_invoice", "customer"),
            invoiceDocs("sales_refunds", L("مرتجعات المبيعات", "Sales returns"), L("الإشعارات الدائنة للعملاء", "Customer credit notes"), "fa-undo", "out_refund", "customer"),
            invoiceDocs("sales_unpaid", L("فواتير غير مسددة", "Unpaid invoices"), L("فواتير المبيعات غير المسددة أو المسددة جزئياً", "Sales invoices not paid or partially paid"), "fa-exclamation-circle", "out_invoice", "customer", { domain: [["move_type", "=", "out_invoice"], ["state", "=", "posted"], ["payment_state", "in", ["not_paid", "partial"]]], dateMode: "upto", period: "today" }),
            invoiceDocs("sales_overdue", L("فواتير متأخرة السداد", "Overdue invoices"), L("فواتير المبيعات التي تجاوزت تاريخ استحقاقها ولم تُسدد", "Sales invoices past their due date and not paid"), "fa-clock-o", "out_invoice", "customer", { domain: [["move_type", "=", "out_invoice"], ["state", "=", "posted"], ["payment_state", "in", ["not_paid", "partial"]]], overdue: true, dateMode: "upto", period: "today", order: "invoice_date_due, name" }),
            AGED_RECEIVABLE,
            invoiceAnalysis("sinv_by_customer", L("فواتير المبيعات حسب العميل", "Sales invoices by customer"), L("صافي المبيعات المفوترة (بعد المرتجعات) لكل عميل", "Net invoiced sales (after returns) per customer"), "fa-users", ["out_invoice", "out_refund"], "customer", "partner_id"),
            invoiceAnalysis("sinv_by_product", L("فواتير المبيعات حسب المنتج", "Sales invoices by product"), L("الكميات والمبالغ المفوترة والهامش لكل منتج", "Invoiced quantities, amounts and margin per product"), "fa-cube", ["out_invoice", "out_refund"], "customer", "product_id"),
            invoiceAnalysis("sinv_by_category", L("فواتير المبيعات حسب فئة المنتج", "Sales invoices by product category"), L("المبيعات المفوترة حسب فئات المنتجات", "Invoiced sales per product category"), "fa-sitemap", ["out_invoice", "out_refund"], "customer", "product_categ_id"),
            invoiceAnalysis("sinv_by_salesperson", L("فواتير المبيعات حسب المندوب", "Sales invoices by salesperson"), L("المبيعات المفوترة لكل مندوب", "Invoiced sales per salesperson"), "fa-user", ["out_invoice", "out_refund"], "customer", "invoice_user_id"),
            invoiceAnalysis("sinv_by_month", L("فواتير المبيعات الشهرية", "Monthly sales invoices"), L("المبيعات المفوترة شهراً بشهر", "Invoiced sales month by month"), "fa-calendar", ["out_invoice", "out_refund"], "customer", "invoice_date:month"),
        ],
    },
    {
        key: "purchase_invoices", icon: "fa-file-text", color: "#1C7ED6", name: L("فواتير المشتريات", "Purchase invoices"),
        reports: [
            invoiceDocs("purchase_invoices", L("تقرير فواتير المشتريات", "Purchase invoices report"), L("كل فواتير الموردين المرحّلة بالمبالغ والمتبقي وحالة السداد", "All posted vendor bills with amounts, amount due and payment status"), "fa-file-text", "in_invoice", "vendor"),
            invoiceDocs("purchase_refunds", L("مرتجعات المشتريات", "Purchase returns"), L("الإشعارات الدائنة من الموردين", "Vendor credit notes"), "fa-reply", "in_refund", "vendor"),
            invoiceDocs("purchase_unpaid", L("فواتير موردين غير مسددة", "Unpaid bills"), L("فواتير الموردين غير المسددة أو المسددة جزئياً", "Vendor bills not paid or partially paid"), "fa-exclamation-circle", "in_invoice", "vendor", { domain: [["move_type", "=", "in_invoice"], ["state", "=", "posted"], ["payment_state", "in", ["not_paid", "partial"]]], dateMode: "upto", period: "today" }),
            invoiceDocs("purchase_overdue", L("فواتير موردين متأخرة", "Overdue bills"), L("فواتير الموردين التي تجاوزت تاريخ استحقاقها ولم تُسدد", "Vendor bills past their due date and not paid"), "fa-clock-o", "in_invoice", "vendor", { domain: [["move_type", "=", "in_invoice"], ["state", "=", "posted"], ["payment_state", "in", ["not_paid", "partial"]]], overdue: true, dateMode: "upto", period: "today", order: "invoice_date_due, name" }),
            AGED_PAYABLE,
            invoiceAnalysis("pinv_by_vendor", L("فواتير المشتريات حسب المورد", "Purchase invoices by vendor"), L("صافي المشتريات المفوترة (بعد المرتجعات) لكل مورد", "Net billed purchases (after returns) per vendor"), "fa-building", ["in_invoice", "in_refund"], "vendor", "partner_id", -1),
            invoiceAnalysis("pinv_by_product", L("فواتير المشتريات حسب المنتج", "Purchase invoices by product"), L("الكميات والمبالغ المفوترة لكل منتج", "Billed quantities and amounts per product"), "fa-cube", ["in_invoice", "in_refund"], "vendor", "product_id", -1),
            invoiceAnalysis("pinv_by_category", L("فواتير المشتريات حسب فئة المنتج", "Purchase invoices by product category"), L("المشتريات المفوترة حسب فئات المنتجات", "Billed purchases per product category"), "fa-sitemap", ["in_invoice", "in_refund"], "vendor", "product_categ_id", -1),
            invoiceAnalysis("pinv_by_month", L("فواتير المشتريات الشهرية", "Monthly purchase invoices"), L("المشتريات المفوترة شهراً بشهر", "Billed purchases month by month"), "fa-calendar", ["in_invoice", "in_refund"], "vendor", "invoice_date:month", -1),
        ],
    },
    {
        key: "finance", icon: "fa-money", color: "#233D78", name: L("التقارير المالية", "Financial reports"),
        reports: [
            { key: "customer_statement", name: L("كشف حساب عميل", "Customer statement"), desc: L("لعميل واحد تختاره: رصيد أول المدة وحركات الفترة والرصيد بعد كل حركة", "For one customer you choose: opening balance, movements and running balance"), icon: "fa-user", kind: "statement", needPartner: true, accountType: "asset_receivable", partner: "partner_id", partnerLabel: L("العميل", "Customer") },
            { key: "vendor_statement", name: L("كشف حساب مورد", "Vendor statement"), desc: L("لمورد واحد تختاره: رصيد أول المدة وحركات الفترة والرصيد بعد كل حركة", "For one vendor you choose: opening balance, movements and running balance"), icon: "fa-building", kind: "statement", needPartner: true, accountType: "liability_payable", partner: "partner_id", partnerLabel: L("المورد", "Vendor") },
            { key: "customer_statement_detailed", name: L("كشف حساب عميل تفصيلي", "Detailed customer statement"), desc: L("كشف الحساب ومعه تفاصيل كل مستند: بنود الفواتير وبيان السندات وسطور القيود؛ PDF بالعرض وExcel", "The statement with the details of each document: invoice lines, voucher memos, journal entry lines; landscape PDF and Excel"), icon: "fa-file-text-o", kind: "action", requires: ["x_ods_partner_statement"], action: "odoshare_partner_statement.action_server_statement_detailed_new", context: { ods_account_type: "receivable" } },
            { key: "vendor_statement_detailed", name: L("كشف حساب مورد تفصيلي", "Detailed vendor statement"), desc: L("كشف الحساب ومعه تفاصيل كل مستند: بنود فواتير الشراء وبيان سندات الصرف وسطور القيود؛ PDF بالعرض وExcel", "The statement with the details of each document: bill lines, payment memos, journal entry lines; landscape PDF and Excel"), icon: "fa-file-text-o", kind: "action", requires: ["x_ods_partner_statement"], action: "odoshare_partner_statement.action_server_statement_detailed_new", context: { ods_account_type: "payable" } },
            paymentDocs("customer_payments", L("التحصيلات عن فترة (سندات القبض)", "Receipts for a period"), L("المبالغ المقبوضة من العملاء حسب الخزينة أو البنك", "Amounts received from customers, by cash or bank"), "fa-arrow-down", "inbound", "customer"),
            paymentDocs("vendor_payments", L("المدفوعات عن فترة (سندات الصرف)", "Payments for a period"), L("المبالغ المدفوعة للموردين حسب الخزينة أو البنك", "Amounts paid to vendors, by cash or bank"), "fa-arrow-up", "outbound", "supplier"),
            { key: "collections", name: L("تحصيلات المناديب", "Collections by salesperson"), desc: L("ما حُصِّل من فواتير المبيعات في الفترة لكل مندوب (مندوب الفاتورة)", "Amounts collected on sales invoices in the period, per salesperson (of the invoice)"), icon: "fa-handshake-o", kind: "collections", model: "account.move", ownable: true, partner: "partner_id", partnerLabel: L("العميل", "Customer") },
            AGED_RECEIVABLE,
            AGED_PAYABLE,
            { key: "customer_balances", name: L("أرصدة العملاء", "Customer balances"), desc: L("رصيد أول المدة والمدين والدائن والرصيد الختامي لكل عميل", "Opening balance, debit, credit and closing balance per customer"), icon: "fa-list-ol", kind: "ledger", groupField: "partner_id", accountTypes: ["asset_receivable"], partner: "partner_id" },
            { key: "vendor_balances", name: L("أرصدة الموردين", "Vendor balances"), desc: L("رصيد أول المدة والمدين والدائن والرصيد الختامي لكل مورد", "Opening balance, debit, credit and closing balance per vendor"), icon: "fa-list-ol", kind: "ledger", groupField: "partner_id", accountTypes: ["liability_payable"], partner: "partner_id", invert: true },
        ],
    },
    {
        key: "stock", icon: "fa-cubes", color: "#F08C00", name: L("المخازن", "Inventory"), requires: ["stock.quant"],
        reports: [
            { key: "stock_on_hand", name: L("المخزون الحالي", "Stock on hand"), desc: L("الكميات المتاحة والمحجوزة في المواقع الداخلية الآن", "Available and reserved quantities in internal locations now"), icon: "fa-cubes", kind: "analysis", model: "stock.quant", dateMode: "none", domain: [["location_id.usage", "=", "internal"]], measures: [{ field: "quantity", label: L("الكمية المتاحة", "On hand"), type: "qty" }, { field: "reserved_quantity", label: L("الكمية المحجوزة", "Reserved"), type: "qty" }], groupbys: [G.product, G.location, G.lot], groupby: "product_id", product: "product_id" },
            { key: "stock_by_location", name: L("المخزون حسب الموقع", "Stock by location"), desc: L("الكميات في كل مستودع وموقع", "Quantities in each warehouse location"), icon: "fa-map-marker", kind: "analysis", model: "stock.quant", dateMode: "none", domain: [["location_id.usage", "=", "internal"]], measures: [{ field: "quantity", label: L("الكمية المتاحة", "On hand"), type: "qty" }, { field: "reserved_quantity", label: L("الكمية المحجوزة", "Reserved"), type: "qty" }], groupbys: [G.location, G.product, G.lot], groupby: "location_id", product: "product_id" },
            { key: "stock_valuation", name: L("تقييم المخزون", "Stock valuation"), desc: L("كمية كل منتج وتكلفته وقيمته حتى تاريخ معيّن، حسب فئة المنتج", "Quantity, cost and value of each product up to a date, by product category"), icon: "fa-money", kind: "valuation", dateMode: "upto", period: "today", product: "product_id" },
            { key: "product_movement", name: L("كارت الصنف", "Item card"), desc: L("رصيد أول المدة والوارد والصادر والرصيد بعد كل حركة؛ وبلا منتج: ملخص كل المنتجات", "Opening quantity, in, out and running balance; without a product: summary of all products"), icon: "fa-exchange", kind: "movement", product: "product_id" },
            { key: "stock_moves", name: L("سجل حركات المخزون", "Stock moves history"), desc: L("كل الحركات المنفّذة: من، إلى، الكمية", "All done moves: from, to, quantity"), icon: "fa-history", kind: "docs", model: "stock.move.line", dateField: "date", datetime: true, domain: [["state", "=", "done"]], product: "product_id", columns: [{ field: "date", label: L("التاريخ", "Date"), type: "date" }, { field: "reference", label: L("المرجع", "Reference"), type: "text" }, { field: "product_id", label: L("المنتج", "Product"), type: "m2o" }, { field: "lot_id", label: L("التشغيلة / التسلسل", "Lot / serial"), type: "m2o" }, { field: "location_id", label: L("من", "From"), type: "m2o" }, { field: "location_dest_id", label: L("إلى", "To"), type: "m2o" }, { field: "quantity", label: L("الكمية", "Quantity"), type: "qty" }, { field: "product_uom_id", label: L("الوحدة", "Unit"), type: "m2o" }], groupbys: [G.product, G.location, G.destination, G.month("date")], order: "date desc, id desc" },
            { key: "moves_analysis", name: L("تحليل الحركات", "Moves analysis"), desc: L("الكميات المنفّذة حسب المنتج ونوع العملية والشهر", "Done quantities by product, operation type and month"), icon: "fa-bar-chart", kind: "analysis", model: "stock.move", dateField: "date", datetime: true, domain: [["state", "=", "done"]], measures: [{ field: "product_qty", label: L("الكمية", "Quantity"), type: "qty" }], groupbys: [G.pickingType, G.product, G.destination, G.month("date")], groupby: "picking_type_id", product: "product_id", partner: "partner_id" },
            pickingDocs("receipts", L("الاستلامات", "Receipts"), L("عمليات استلام البضاعة من الموردين", "Goods received from vendors"), "fa-download", "incoming"),
            pickingDocs("deliveries", L("التسليمات", "Deliveries"), L("عمليات تسليم البضاعة للعملاء", "Goods delivered to customers"), "fa-upload", "outgoing"),
            pickingDocs("internal_transfers", L("التحويلات الداخلية", "Internal transfers"), L("التحويلات بين المواقع والمستودعات", "Transfers between locations and warehouses"), "fa-random", "internal"),
            { key: "lot_tracking", name: L("تتبع التشغيلات والأرقام التسلسلية", "Lot and serial number traceability"), desc: L("كل حركة لكل تشغيلة أو رقم تسلسلي: التاريخ والمستند ومن أين وإلى أين والكمية", "Every move of each lot or serial number: date, document, from, to and quantity"), icon: "fa-random", kind: "docs", model: "stock.move.line", requires: ["stock.lot"], userGroup: "stock.group_production_lot",
                dateField: "date", datetime: true, domain: [["state", "=", "done"], ["lot_id", "!=", false]], product: "product_id", partner: "picking_partner_id",
                columns: [{ field: "date", label: L("التاريخ", "Date"), type: "date" }, { field: "reference", label: L("المرجع", "Reference"), type: "text" }, { field: "product_id", label: L("المنتج", "Product"), type: "m2o" },
                    { field: "lot_id", label: L("التشغيلة / الرقم التسلسلي", "Lot / serial number"), type: "m2o" }, { field: "location_id", label: L("من", "From"), type: "m2o" }, { field: "location_dest_id", label: L("إلى", "To"), type: "m2o" },
                    { field: "quantity", label: L("الكمية", "Quantity"), type: "qty" }],
                groupbys: [G.lot, G.product, G.month("date")], groupby: "lot_id", order: "date, id" },
            { key: "expiry_dates", name: L("تواريخ الصلاحية", "Expiration dates"), desc: L("الكميات الموجودة لكل تشغيلة بتاريخ انتهاء صلاحيتها وتاريخ سحبها، الأقرب انتهاءً أولاً", "Quantities on hand of each lot with its expiration and removal dates, the soonest first"), icon: "fa-hourglass-half", kind: "docs", model: "stock.quant", requiresFields: ["expiration_date"], dateMode: "none", product: "product_id",
                domain: [["location_id.usage", "=", "internal"], ["quantity", ">", 0], ["expiration_date", "!=", false]],
                columns: [{ field: "product_id", label: L("المنتج", "Product"), type: "m2o" }, { field: "lot_id", label: L("التشغيلة", "Lot"), type: "m2o" }, { field: "location_id", label: L("الموقع", "Location"), type: "m2o" },
                    { field: "quantity", label: L("الكمية", "Quantity"), type: "qty" }, { field: "expiration_date", label: L("تاريخ انتهاء الصلاحية", "Expiration date"), type: "date" }, { field: "removal_date", label: L("تاريخ السحب", "Removal date"), type: "date" }],
                groupbys: [G.product, G.location, G.month("expiration_date")], order: "expiration_date, id" },
            { key: "negative_stock", name: L("أصناف بالسالب", "Negative stock"), desc: L("المنتجات التي رصيدها سالب في أي موقع داخلي", "Products with a negative quantity in an internal location"), icon: "fa-minus-circle", kind: "docs", model: "stock.quant", dateMode: "none", domain: [["location_id.usage", "=", "internal"], ["quantity", "<", 0]], product: "product_id", columns: [{ field: "product_id", label: L("المنتج", "Product"), type: "m2o" }, { field: "location_id", label: L("الموقع", "Location"), type: "m2o" }, { field: "lot_id", label: L("التشغيلة / التسلسل", "Lot / serial"), type: "m2o" }, { field: "quantity", label: L("الكمية", "Quantity"), type: "qty" }], groupbys: [G.location], order: "quantity" },
        ],
    },
    {
        key: "accounting", icon: "fa-book", color: "#8B5A2B", name: L("الحسابات", "Accounting"),
        reports: [
            { key: "pnl", name: L("قائمة الدخل", "Income statement"), desc: L("الإيرادات والتكاليف والمصروفات ومجمل الربح وصافي الربح", "Income, costs, expenses, gross profit and net profit"), icon: "fa-line-chart", kind: "pnl", period: "this_year" },
            { key: "balance_sheet", name: L("قائمة المركز المالي", "Balance sheet"), desc: L("الأصول والالتزامات وحقوق الملكية في تاريخ معيّن", "Assets, liabilities and equity at a date"), icon: "fa-calculator", kind: "balance", dateMode: "upto", period: "today" },
            { key: "trial_balance", name: L("ميزان المراجعة", "Trial balance"), desc: L("رصيد أول المدة وحركة الفترة ورصيد آخر المدة لكل حساب، مدين ودائن", "Opening, period and closing balances per account, debit and credit"), icon: "fa-th-list", kind: "trial", period: "this_year" },
            { key: "general_ledger", name: L("دفتر الأستاذ العام", "General ledger"), desc: L("أرصدة الحسابات، وكل حساب يُفتح على قيوده بالرصيد بعد كل قيد", "Account balances; each account opens on its journal items with a running balance"), icon: "fa-book", kind: "ledger", groupField: "account_id", period: "this_year", partner: "partner_id" },
            { key: "cash_book", name: L("دفتر النقدية والبنوك", "Cash and bank book"), desc: L("حركة الخزائن والبنوك وأرصدتها", "Movements and balances of cash and bank accounts"), icon: "fa-university", kind: "ledger", groupField: "account_id", partner: "partner_id",
                amlDomain: ["|", ["account_id.account_type", "=", "asset_cash"], "&", ["journal_id.type", "in", ["bank", "cash"]], ["account_id.account_type", "not in", ["asset_receivable", "liability_payable"]]] },
            { key: "partner_ledger", name: L("كشف حساب الأطراف", "Partner ledger"), desc: L("حركة العملاء والموردين على حسابات الذمم", "Customers' and vendors' movements on receivable and payable accounts"), icon: "fa-address-book-o", kind: "ledger", groupField: "partner_id", accountTypes: ["asset_receivable", "liability_payable"], partner: "partner_id" },
            { key: "journal_audit", name: L("تقرير القيود اليومية", "Journal entries report"), desc: L("القيود المرحّلة بأسطرها: الحساب والمدين والدائن", "Posted journal entries with their lines: account, debit and credit"), icon: "fa-list-alt", kind: "docs", model: "account.move.line", dateField: "date", domain: [["parent_state", "=", "posted"], ["display_type", "not in", ["line_section", "line_note"]]], partner: "partner_id", columns: [{ field: "date", label: L("التاريخ", "Date"), type: "date" }, { field: "move_name", label: L("القيد", "Entry"), type: "text" }, { field: "account_id", label: L("الحساب", "Account"), type: "m2o" }, { field: "partner_id", label: L("الشريك", "Partner"), type: "m2o" }, { field: "name", label: L("البيان", "Label"), type: "text" }, { field: "debit", label: L("مدين", "Debit"), type: "num" }, { field: "credit", label: L("دائن", "Credit"), type: "num" }], groupbys: [G.move, G.journal, G.account, G.month("date")], groupby: "move_id", order: "date desc, move_name desc, id", openField: "move_id" },
            { key: "unposted", name: L("تقرير القيود غير المرحّلة", "Unposted entries"), desc: L("الفواتير والسندات والقيود اليدوية التي ما زالت مسودة، فلا تدخل في الأرصدة ولا التقارير", "Invoices, vouchers and manual entries still in draft, so missing from the balances and the reports"), icon: "fa-exclamation-circle", kind: "docs", model: "account.move", dateField: "date", domain: [["state", "=", "draft"]], partner: "partner_id",
                columns: [{ field: "display_name", label: L("المستند", "Document"), type: "text" }, { field: "date", label: L("التاريخ", "Date"), type: "date" }, { field: "journal_id", label: L("دفتر اليومية", "Journal"), type: "m2o" },
                    { field: "move_type", label: L("النوع", "Type"), type: "sel" }, { field: "partner_id", label: L("الشريك", "Partner"), type: "m2o" }, { field: "ref", label: L("المرجع", "Reference"), type: "text" },
                    { field: "amount_total_signed", label: L("الإجمالي", "Total"), type: "num", abs: true }],
                groupbys: [G.journal, { key: "move_type", label: L("النوع", "Type") }, G.month("date")], order: "date desc, id desc" },
            { key: "audit_trail", name: L("تقرير التدقيق وتتبع التعديلات", "Audit trail"), desc: L("سجل التعديلات على القيود والفواتير: من عدّل، ومتى، والقيمة قبل التعديل وبعده", "Changes made to entries and invoices: who, when, and the values before and after"), icon: "fa-history", kind: "action", requires: ["mail.message"], action: "account.action_account_audit_trail_report" },
            { key: "cash_flow", name: L("قائمة التدفقات النقدية", "Cash flow statement"), desc: L("النقدية الداخلة والخارجة من الأنشطة التشغيلية والاستثمارية والتمويلية، ورصيد النقدية أول المدة وآخرها", "Cash in and out from operating, investing and financing activities, with the opening and closing cash"), icon: "fa-exchange", kind: "cashflow", period: "this_year" },
            { key: "cash_flow_monthly", name: L("التدفقات النقدية الشهرية", "Monthly cash flow"), desc: L("التدفقات النقدية لكل نشاط وكل حساب شهراً بشهر، مع رصيد النقدية أول وآخر كل شهر", "Cash flows of each activity and account month by month, with the opening and closing cash of each month"), icon: "fa-calendar", kind: "cashflow", monthly: true, period: "this_year" },
            { key: "equity_changes", name: L("قائمة التغيرات في حقوق الملكية", "Statement of changes in equity"), desc: L("رصيد كل بند من حقوق الملكية أول المدة، وصافي الربح، والزيادات والتخفيضات، والرصيد آخر المدة", "Each equity item: opening balance, net profit, increases, decreases and closing balance"), icon: "fa-pie-chart", kind: "equity", period: "this_year" },
            { key: "account_analysis", name: L("تحليل الحسابات", "Accounts analysis"), desc: L("المدين والدائن والرصيد حسب الحساب أو دفتر اليومية أو الشريك أو الشهر", "Debit, credit and balance by account, journal, partner or month"), icon: "fa-pie-chart", kind: "analysis", model: "account.move.line", dateField: "date", domain: [["parent_state", "=", "posted"]], measures: [{ field: "debit", label: L("مدين", "Debit"), type: "num" }, { field: "credit", label: L("دائن", "Credit"), type: "num" }, { field: "balance", label: L("الرصيد", "Balance"), type: "num" }], groupbys: [G.account, G.journal, G.partner, G.month("date")], groupby: "account_id", partner: "partner_id", noSort: true },
        ],
    },
    {
        key: "assets", icon: "fa-building", color: "#8B5A2B", name: L("الأصول الثابتة", "Fixed assets"), requires: ["x_ods_asset"],
        reports: [
            { key: "asset_register", name: L("سجل الأصول الثابتة", "Fixed asset register"), desc: L("كل الأصول بالتكلفة ومجمع الإهلاك والقيمة الدفترية والحالة", "Every asset with its cost, accumulated depreciation, book value and status"), icon: "fa-list-alt", kind: "docs", model: "x_ods_asset", dateField: "x_acq_date", dateMode: "none", domain: [["x_state", "!=", "draft"]],
                columns: [{ field: "x_code", label: L("الرمز", "Reference"), type: "text" }, { field: "x_name", label: L("الأصل", "Asset"), type: "text" }, { field: "x_category_id", label: L("الفئة", "Category"), type: "m2o" }, { field: "x_acq_date", label: L("تاريخ الشراء", "Acquisition date"), type: "date" }, { field: "x_method", label: L("الطريقة", "Method"), type: "sel" }, { field: "x_value", label: L("التكلفة", "Cost"), type: "num" }, { field: "x_depreciated", label: L("مجمع الإهلاك", "Accumulated depreciation"), type: "num" }, { field: "x_book_value", label: L("القيمة الدفترية", "Book value"), type: "num" }, { field: "x_state", label: L("الحالة", "Status"), type: "sel" }],
                groupbys: [{ key: "x_category_id", label: L("الفئة", "Category") }, { key: "x_state", label: L("الحالة", "Status") }], order: "x_code, x_name" },
            { key: "asset_by_category", name: L("الأصول حسب الفئة", "Assets by category"), desc: L("التكلفة ومجمع الإهلاك والقيمة الدفترية لكل فئة", "Cost, accumulated depreciation and book value per category"), icon: "fa-sitemap", kind: "analysis", model: "x_ods_asset", dateField: "x_acq_date", dateMode: "upto", period: "today", domain: [["x_state", "in", ["open", "paused", "close"]]],
                measures: [{ field: "x_value", label: L("التكلفة", "Cost"), type: "num" }, { field: "x_depreciated", label: L("مجمع الإهلاك", "Accumulated depreciation"), type: "num" }, { field: "x_book_value", label: L("القيمة الدفترية", "Book value"), type: "num" }],
                groupbys: [{ key: "x_category_id", label: L("الفئة", "Category") }, { key: "x_state", label: L("الحالة", "Status") }], groupby: "x_category_id" },
            { key: "asset_depreciation", name: L("إهلاك الفترة", "Depreciation of the period"), desc: L("قيود الإهلاك المرحّلة في الفترة لكل أصل، مع المقارنة بالفترة السابقة", "Depreciation posted in the period per asset, compared with the previous period"), icon: "fa-line-chart", kind: "analysis", model: "x_ods_asset_line", dateField: "x_date", domain: [["x_move_id", "!=", false]],
                measures: [{ field: "x_amount", label: L("الإهلاك", "Depreciation"), type: "num" }],
                groupbys: [{ key: "x_asset_id", label: L("الأصل", "Asset") }, G.month("x_date")], groupby: "x_asset_id" },
            { key: "asset_board", name: L("جدول الإهلاك القادم", "Upcoming depreciation"), desc: L("أقساط الإهلاك التي لم تُرحّل بعد، شهرًا بشهر", "Depreciation not posted yet, month by month"), icon: "fa-calendar", kind: "docs", model: "x_ods_asset_line", dateField: "x_date", period: "this_year", domain: [["x_move_id", "=", false], ["x_asset_id.x_state", "in", ["open", "paused"]]],
                columns: [{ field: "x_date", label: L("التاريخ", "Date"), type: "date" }, { field: "x_asset_id", label: L("الأصل", "Asset"), type: "m2o" }, { field: "x_amount", label: L("الإهلاك", "Depreciation"), type: "num" }, { field: "x_cumulative", label: L("المجمع", "Accumulated"), type: "num" }, { field: "x_remaining", label: L("القيمة الدفترية", "Book value"), type: "num" }],
                groupbys: [{ key: "x_asset_id", label: L("الأصل", "Asset") }, G.month("x_date")], order: "x_date, id" },
            { key: "asset_disposals", name: L("الأصول المباعة والمستبعدة", "Sold and disposed assets"), desc: L("الأصول المباعة أو المستبعدة في الفترة بمبلغ البيع وقيدها", "Assets sold or disposed of in the period, with the sale amount and the entry"), icon: "fa-minus-circle", kind: "docs", model: "x_ods_asset", dateField: "x_disposal_date", domain: [["x_state", "=", "disposed"]],
                columns: [{ field: "x_code", label: L("الرمز", "Reference"), type: "text" }, { field: "x_name", label: L("الأصل", "Asset"), type: "text" }, { field: "x_category_id", label: L("الفئة", "Category"), type: "m2o" }, { field: "x_disposal_date", label: L("التاريخ", "Date"), type: "date" }, { field: "x_value", label: L("التكلفة", "Cost"), type: "num" }, { field: "x_depreciated", label: L("مجمع الإهلاك", "Accumulated depreciation"), type: "num" }, { field: "x_disposal_amount", label: L("مبلغ البيع", "Sale amount"), type: "num" }, { field: "x_disposal_move_id", label: L("القيد", "Entry"), type: "m2o" }],
                groupbys: [{ key: "x_category_id", label: L("الفئة", "Category") }, G.month("x_disposal_date")], order: "x_disposal_date desc" },
        ],
    },
    {
        key: "stock_accounting", requires: ["stock.quant", "stock.move"],
        reports: [
            { key: "stock_moves_value", sec: "stock", name: L("حركة المخزون المحاسبية", "Inventory accounting movement"), desc: L("قيمة المخزون أول المدة والوارد والصادر وتعديلات التقييم وقيمة آخر المدة لكل منتج", "Opening value, in, out, valuation adjustments and closing value of each product"), icon: "fa-exchange", kind: "stock_moves_value", period: "this_month", product: "product_id" },
            { key: "cogs", sec: "stock", name: L("تحليل تكلفة البضاعة المباعة", "Cost of goods sold analysis"), desc: L("لكل منتج: الكمية المباعة وصافي المبيعات وتكلفتها ومجمل الربح والهامش", "For each product: quantity sold, net sales, their cost, gross profit and margin"), icon: "fa-line-chart", kind: "cogs", period: "this_month", product: "product_id" },
            { key: "stock_diff", sec: "stock", name: L("فروقات تقييم المخزون", "Stock valuation differences"), desc: L("قيمة المخزون في المخازن مقابل رصيد حساب تقييم المخزون في الحسابات، والفرق بينهما", "Stock value in the inventory against the stock valuation account balance, and the difference"), icon: "fa-calculator", kind: "stock_diff", dateMode: "upto", period: "today" },
        ],
    },
    {
        key: "stock_analysis", requires: ["stock.quant", "stock.move"],
        reports: [
            { key: "inventory_count", sec: "stock", name: L("الجرد الفعلي والفروقات", "Physical count and differences"), desc: L("الكميات المعدودة مقابل الكميات في النظام: الجرد المسجَّل الذي لم يُطبَّق، والجرد المطبَّق في الفترة بفروقه وقيمتها", "Counted against system quantities: counts recorded not applied yet, and counts applied in the period with their differences and value"), icon: "fa-list-ol", kind: "inventory_count", period: "this_month", product: "product_id" },
            { key: "stock_adjustments", sec: "stock", name: L("التسويات المخزنية", "Stock adjustments"), desc: L("الزيادة والنقص بالكمية والقيمة من تسويات الجرد والإتلاف والفاقد، لكل موقع تسوية ومنتج", "Increases and decreases in quantity and value from inventory adjustments, scrap and loss, by adjustment location and product"), icon: "fa-random", kind: "stock_adjustments", period: "this_month", product: "product_id" },
            { key: "stock_aging", sec: "stock", name: L("أعمار المخزون", "Stock aging"), desc: L("قيمة أو كمية المخزون موزّعة حسب مدة بقائه في المخزن، بأعمدة تختارها، حسب الموقع أو بطبقات الاستلام FIFO، بالمستودع والفئة", "Stock value or quantity by how long it has been in stock, with the columns you choose, by location or by FIFO receipt layers, by warehouse and category"), icon: "fa-hourglass-end", kind: "stock_aging", dateMode: "upto", product: "product_id", warehouse: true, category: true,
              options: [
                  { key: "cols", default: "", label: (t) => t.si.agingCols, choices: (t) => [["", t.si.agingStd], ["15", t.si.agingEvery(15)], ["30", t.si.agingEvery(30)], ["60", t.si.agingEvery(60)], ["90", t.si.agingEvery(90)]] },
                  { key: "basis", default: "quant", label: (t) => t.si.agingBasis, choices: (t) => [["quant", t.si.agingQuant], ["fifo", t.si.agingFifo]] },
                  { key: "measure", default: "value", label: (t) => t.si.agingMeasure, choices: (t) => [["value", t.si.agingValue], ["qty", t.si.agingQty]] },
                  { key: "show", default: "all", label: (t) => t.si.agingShow, choices: (t) => [["all", t.si.agingAll], ["old", t.si.agingOld]] },
              ] },
            { key: "item_movement", sec: "stock", name: L("تحليل حركة الأصناف", "Item movement analysis"), desc: L("الأصناف سريعة الحركة والبطيئة والراكدة في الفترة، بالكمية الصادرة وآخر صرف", "Fast, slow and non-moving items of the period, with the quantity out and the last issue"), icon: "fa-bar-chart", kind: "item_movement", period: "this_year", product: "product_id" },
            { key: "stock_forecast", sec: "stock", name: L("الكميات المتوقعة", "Forecasted quantities"), desc: L("الرصيد الحالي والوارد والصادر المتوقع والرصيد المتوقع والمتاح للاستخدام لكل منتج", "On hand, incoming, outgoing, forecast and free quantity of each product"), icon: "fa-line-chart", kind: "forecast", dateMode: "none", product: "product_id" },
            { key: "reorder", sec: "stock", name: L("إعادة الطلب والنواقص", "Reordering and shortages"), desc: L("الأصناف تحت الحد الأدنى في قواعد إعادة الطلب والكمية المطلوب طلبها، والنواقص بلا قاعدة", "Items below the minimum of their reordering rule with the quantity to order, and shortages without a rule"), icon: "fa-exclamation-triangle", kind: "reorder", dateMode: "none", product: "product_id", requires: ["stock.warehouse.orderpoint"] },
            { key: "inventory_turnover", sec: "stock", name: L("تحليل معدل دوران المخزون", "Inventory turnover analysis"), desc: L("لكل منتج: متوسط قيمة المخزون وتكلفة البضاعة المباعة ومعدل الدوران وعدد أيام بقاء المخزون", "For each product: average inventory value, cost of goods sold, turnover and days in stock"), icon: "fa-refresh", kind: "inventory_turnover", period: "this_year", product: "product_id" },
        ],
    },
    {
        key: "salespeople_extra",
        reports: [
            { key: "quote_conversion", name: L("معدل تحويل عروض الأسعار", "Quotation conversion rate"), desc: L("لكل مسؤول مبيعات: عدد عروض الأسعار والمؤكد منها والملغى ونسبة التحويل وقيمتها", "For each salesperson: quotations, confirmed, cancelled, conversion rate and amounts"), icon: "fa-exchange", kind: "quote_conversion", model: "sale.order", requires: ["sale.order"], ownable: true, partner: "partner_id", period: "this_month" },
            invoiceDocs("sp_receivables", L("مديونية عملاء المندوب", "Receivables by salesperson"), L("فواتير المبيعات غير المسددة لكل مسؤول مبيعات، بالمتبقي وتاريخ الاستحقاق", "Unpaid sales invoices of each salesperson, with the amount due and the due date"), "fa-hourglass-half", "out_invoice", "customer",
                { domain: [["move_type", "=", "out_invoice"], ["state", "=", "posted"], ["payment_state", "in", ["not_paid", "partial"]]], dateMode: "upto", period: "today", groupby: "invoice_user_id", order: "invoice_date_due, name" }),
            { key: "inactive_customers", name: L("العملاء غير النشطين", "Inactive customers"), desc: L("العملاء الذين اشتروا في الاثني عشر شهراً السابقة ولم يشتروا في الفترة، لكل مسؤول مبيعات", "Customers who bought in the previous twelve months but not in the period, by salesperson"), icon: "fa-user", kind: "inactive_customers", model: "account.move", ownable: true, period: "this_month" },
        ],
    },
    {
        key: "analytic", requires: ["account.analytic.line"],
        reports: [
            { key: "analytic_accounts", sec: "accounting", name: L("تقرير الحسابات التحليلية", "Analytic accounts report"), desc: L("الإيرادات والمصروفات على كل حساب تحليلي، وتفصيلها حسب الحساب المالي أو الشهر أو الشريك", "Income and expenses of each analytic account, detailed by financial account, month or partner"), icon: "fa-sitemap", kind: "analysis", model: "account.analytic.line", dateField: "date", partner: "partner_id",
                measures: [{ field: "amount", label: L("المبلغ (إيراد + / مصروف −)", "Amount (income + / expense −)"), type: "num" }],
                groupbys: [{ key: "account_id", label: L("الحساب التحليلي", "Analytic account") }, { key: "general_account_id", label: L("الحساب المالي", "Financial account") }, G.month("date"), G.partner], groupby: "account_id" },
            { key: "cost_centers", sec: "accounting", name: L("تقرير مراكز التكلفة", "Cost centers report"), desc: L("تكاليف كل مركز تكلفة، وتفصيلها حسب حساب المصروف أو الشهر", "The costs of each cost center, detailed by expense account or month"), icon: "fa-pie-chart", kind: "analysis", model: "account.analytic.line", dateField: "date", domain: [["amount", "<", 0]], partner: "partner_id",
                measures: [{ field: "amount", label: L("التكلفة", "Cost"), type: "num", sign: -1 }],
                groupbys: [{ key: "account_id", label: L("مركز التكلفة", "Cost center") }, { key: "general_account_id", label: L("حساب المصروف", "Expense account") }, G.month("date"), G.partner], groupby: "account_id" },
            { key: "analytic_distribution", sec: "accounting", name: L("توزيع المصروفات والإيرادات", "Distribution of income and expenses"), desc: L("كل حساب إيراد أو مصروف وتوزيعه على الحسابات التحليلية ومراكز التكلفة", "Each income or expense account and its distribution on the analytic accounts and cost centers"), icon: "fa-random", kind: "analysis", model: "account.analytic.line", dateField: "date", partner: "partner_id",
                measures: [{ field: "amount", label: L("المبلغ (إيراد + / مصروف −)", "Amount (income + / expense −)"), type: "num" }],
                groupbys: [{ key: "general_account_id", label: L("الحساب المالي", "Financial account") }, { key: "account_id", label: L("الحساب التحليلي", "Analytic account") }, G.month("date")], groupby: "general_account_id" },
        ],
    },
    {
        key: "fin_analysis", requires: ["account.move.line"],
        reports: [
            { key: "revenue_analysis", sec: "accounting", name: L("تحليل الإيرادات", "Revenue analysis"), desc: L("الإيرادات حسب الحساب أو العميل أو المنتج أو الشهر، مع المقارنة بالفترة السابقة", "Revenue by account, customer, product or month, compared with the previous period"), icon: "fa-arrow-up", kind: "analysis", model: "account.move.line", dateField: "date", partner: "partner_id",
                domain: [["parent_state", "=", "posted"], ["account_id.account_type", "in", ["income", "income_other"]]],
                measures: [{ field: "balance", label: L("الإيراد", "Revenue"), type: "num", sign: -1 }],
                groupbys: [G.account, G.partner, G.product, G.month("date")], groupby: "account_id" },
            { key: "expense_analysis", sec: "accounting", name: L("تحليل المصروفات", "Expense analysis"), desc: L("المصروفات والتكاليف حسب الحساب أو المورد أو الشهر، مع المقارنة بالفترة السابقة", "Expenses and costs by account, vendor or month, compared with the previous period"), icon: "fa-arrow-down", kind: "analysis", model: "account.move.line", dateField: "date", partner: "partner_id",
                domain: [["parent_state", "=", "posted"], ["account_id.account_type", "in", ["expense", "expense_depreciation", "expense_direct_cost"]]],
                measures: [{ field: "balance", label: L("المصروف", "Expense"), type: "num" }],
                groupbys: [G.account, G.partner, G.month("date")], groupby: "account_id" },
            { key: "profitability", sec: "accounting", name: L("تحليل الربحية", "Profitability analysis"), desc: L("كل شهر: الإيرادات والتكلفة ومجمل الربح وصافي الربح وهوامشهما", "Each month: revenue, cost, gross profit, net profit and their margins"), icon: "fa-line-chart", kind: "profitability", period: "this_year" },
            { key: "period_compare", sec: "accounting", name: L("مقارنة الفترات المالية", "Period comparison"), desc: L("بنود قائمة الدخل والمركز المالي للفترة المختارة مقابل الفترة السابقة، والتغير ونسبته", "Income statement and financial position items of the chosen period against the previous one, with the change"), icon: "fa-exchange", kind: "period_compare", period: "this_year" },
            { key: "ratios", sec: "accounting", name: L("المؤشرات المالية", "Financial ratios"), desc: L("السيولة والربحية والمديونية والكفاءة التشغيلية ومعدلات دوران المخزون والذمم، مع الفترة السابقة", "Liquidity, profitability, leverage, efficiency, inventory and receivables / payables turnover, with the previous period"), icon: "fa-bar-chart", kind: "ratios", period: "this_year" },
        ],
    },
    {
        key: "reconcile", requires: ["account.move.line"],
        reports: [
            { key: "reconciliation", sec: "finance", name: L("تقرير التسويات والمطابقات", "Reconciliation report"), desc: L("الحركات المفتوحة غير المسوّاة على حسابات العملاء والموردين والحسابات الوسيطة للبنوك، بالمبلغ المتبقي", "Open items not reconciled yet on the customer, vendor and bank transit accounts, with their remaining amount"), icon: "fa-handshake-o", kind: "docs", model: "account.move.line", dateField: "date", dateMode: "upto", period: "today",
                domain: [["parent_state", "=", "posted"], ["account_id.reconcile", "=", true], ["reconciled", "=", false], ["amount_residual", "!=", 0]], partner: "partner_id",
                columns: [{ field: "date", label: L("التاريخ", "Date"), type: "date" }, { field: "move_name", label: L("القيد", "Entry"), type: "text" }, { field: "account_id", label: L("الحساب", "Account"), type: "m2o" },
                    { field: "partner_id", label: L("الشريك", "Partner"), type: "m2o" }, { field: "name", label: L("البيان", "Label"), type: "text" }, { field: "debit", label: L("مدين", "Debit"), type: "num" },
                    { field: "credit", label: L("دائن", "Credit"), type: "num" }, { field: "amount_residual", label: L("المتبقي غير المسوّى", "Unreconciled amount"), type: "num" }],
                groupbys: [G.account, G.partner, G.month("date")], groupby: "account_id", order: "date, id", openField: "move_id" },
        ],
    },
];

const BASE = Object.fromEntries(BY_SECTION.map((sec) => [sec.key, sec]));
function take(from, keys) {
    const sec = BASE[from];
    if (!sec) {
        return [];
    }
    return keys.map((k) => sec.reports.find((r) => r.key === k)).filter(Boolean)
        .map((r) => ({ ...r, requires: [...(sec.requires || []), ...(r.requires || [])] }));
}
const grp = (key, name, reports) => ({ key, name, reports });
const flat = (sec) => {
    const { groups, ...rest } = sec;
    return { ...rest, groups: groups.map((g, i) => ({ key: g.key, name: g.name, num: rest.numbered ? String(i + 1).padStart(2, "0") : false })), reports: groups.flatMap((g) => g.reports.map((r) => ({ ...r, group: g.key }))) };
};

export const SECTION_DEFS = {
    accounting: () => flat({
        key: "accounting", icon: "fa-book", color: "#8B5A2B", name: L("التقارير المحاسبية", "Accounting reports"),
        groups: [
            grp("ledger", L("أ. تقارير الأستاذ والقيود", "A. Ledgers and entries"),
                take("accounting", ["general_ledger", "trial_balance", "journal_audit", "audit_trail", "unposted", "cash_book", "account_analysis"])),
            grp("partners", L("ب. تقارير العملاء والموردين", "B. Customers and vendors"), [
                ...take("finance", ["customer_statement", "vendor_statement", "customer_statement_detailed", "vendor_statement_detailed"]),
                ...take("accounting", ["partner_ledger"]),
                ...take("finance", ["aged_receivable", "aged_payable", "customer_balances", "vendor_balances", "customer_payments", "vendor_payments"]),
            ]),
            grp("assets", L("ج. الأصول الثابتة", "C. Fixed assets"),
                take("assets", ["asset_register", "asset_by_category", "asset_depreciation", "asset_board", "asset_disposals"])),
        ],
    }),
    financial: () => flat({
        key: "financial", icon: "fa-line-chart", color: "#233D78", name: L("التقارير المالية", "Financial reports"),
        groups: [
            grp("statements", L("أ. القوائم المالية", "A. Financial statements"), take("accounting", ["balance_sheet", "pnl", "cash_flow", "cash_flow_monthly", "equity_changes"])),
            grp("analysis", L("ب. التحليل المالي", "B. Financial analysis"), take("fin_analysis", ["revenue_analysis", "expense_analysis", "profitability", "period_compare"])),
            grp("ratios", L("ج. المؤشرات المالية والتسويات", "C. Ratios and reconciliation"), [...take("fin_analysis", ["ratios"]), ...take("reconcile", ["reconciliation"])]),
            grp("analytic", L("د. التقارير التحليلية", "D. Analytic reports"), take("analytic", ["analytic_accounts", "cost_centers", "analytic_distribution"])),
            grp("stock", L("هـ. تقارير المخزون المحاسبية", "E. Inventory accounting"), [
                ...take("stock", ["stock_valuation"]), ...take("stock_accounting", ["stock_moves_value", "cogs", "stock_diff"])]),
        ],
    }),
    vat: () => flat({
        key: "vat", icon: "fa-percent", color: "#1971C2", name: L("ضريبة القيمة المضافة", "VAT"),
        groups: [
            grp("vat", L("التقارير الضريبية", "Tax reports"),
                take("tax", ["tax_return", "vat_summary", "tax_sales", "tax_sales_refunds", "tax_purchases", "tax_purchase_refunds"])),
        ],
    }),
    sales: () => ({ ...BASE.sales }),
    salespeople: () => flat({
        key: "salespeople", icon: "fa-users", color: "#364FC7", name: L("مسؤولو المبيعات", "Salespeople"),
        groups: [
            grp("performance", L("أ. أداء المبيعات", "A. Sales performance"), [
                ...take("sales", ["sales_by_salesperson"]), ...take("sales_invoices", ["sinv_by_salesperson"]), ...take("salespeople_extra", ["quote_conversion"])]),
            grp("collection", L("ب. التحصيل والمديونية", "B. Collections and receivables"), [
                ...take("finance", ["collections"]), ...take("salespeople_extra", ["sp_receivables"]), ...take("sales_invoices", ["sales_overdue"])]),
            grp("customers", L("ج. العملاء", "C. Customers"), take("salespeople_extra", ["inactive_customers"])),
        ],
    }),
    purchases: () => ({ ...BASE.purchases }),
    sales_invoices: () => ({ ...BASE.sales_invoices }),
    purchase_invoices: () => ({ ...BASE.purchase_invoices }),
    stock: () => flat({
        ...BASE.stock, numbered: true,
        groups: [
            grp("balances", L("الأرصدة والتتبع", "Stock balance and traceability"), take("stock", ["stock_on_hand", "stock_by_location", "lot_tracking", "expiry_dates", "negative_stock"])),
            grp("movements", L("الحركة والعمليات", "Stock movements"), take("stock", ["product_movement", "stock_moves", "moves_analysis", "receipts", "deliveries", "internal_transfers"])),
        ],
    }),
    stock_advanced: () => flat({
        key: "stock_advanced", icon: "fa-pie-chart", color: "#E67700", name: L("المخازن المتقدمة", "Advanced inventory"), requires: BASE.stock.requires, numbered: true,
        groups: [
            grp("valuation", L("التقييم والتكلفة", "Inventory valuation"), [
                ...take("stock", ["stock_valuation"]), ...take("stock_accounting", ["stock_moves_value", "cogs", "stock_diff"])]),
            grp("audit", L("الجرد والرقابة", "Audit and adjustments"), take("stock_analysis", ["inventory_count", "stock_adjustments"])),
            grp("analysis", L("التحليل وإعادة الطلب", "Analysis and replenishment"), take("stock_analysis", ["stock_aging", "item_movement", "stock_forecast", "reorder", "inventory_turnover"])),
        ],
    }),
    pos: () => ({ ...BASE.pos }),
    mrp: () => ({ ...BASE.mrp }),
};
