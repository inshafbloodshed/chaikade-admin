import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';

const money = (value) => `Rs. ${Number(value).toFixed(2)}`;
const quantity = (value) => String(Number(Number(value).toFixed(6)));

export function createReportPdf({ report, recipeCost, recipeCostError, openingBalance, isFranchiseAdmin, fromDate, toDate, currentPeriod, lastUpdated }) {
  const doc = new jsPDF();
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 14;
  let y = 18;

  const space = (needed) => {
    if (y + needed > height - 18) {
      doc.addPage();
      y = 18;
    }
  };
  const heading = (text) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(72, 43, 26);
    const lines = doc.splitTextToSize(text, width - margin * 2);
    for (const line of lines) {
      space(18);
      doc.text(line, margin, y);
      y += 6;
    }
  };
  const paragraph = (text) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(75);
    const lines = doc.splitTextToSize(text, width - margin * 2);
    for (const line of lines) {
      space(5);
      doc.text(line, margin, y);
      y += 4.5;
    }
    y += 3;
  };
  const table = (head, body) => {
    space(25);
    autoTable(doc, {
      startY: y,
      head: [head],
      body,
      margin: { top: 18, right: margin, bottom: 18, left: margin },
      styles: { font: 'helvetica', fontSize: 8, cellPadding: 2, overflow: 'linebreak' },
      headStyles: { fillColor: [139, 74, 35] },
      alternateRowStyles: { fillColor: [250, 247, 243] },
      rowPageBreak: 'avoid',
    });
    y = doc.lastAutoTable.finalY + 10;
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(48, 35, 23);
  doc.text('Profit & Loss Report', margin, y);
  y += 8;
  paragraph(`${currentPeriod ? `Current open period (business date ${toDate})` : `${fromDate} to ${toDate}`} | ${isFranchiseAdmin ? 'Your branch' : 'Main Branch'}`);
  paragraph(`Data last updated: ${lastUpdated.toLocaleString()}. Business days start at 3 PM.${currentPeriod ? ' Transactions start after the branch\'s latest day-end.' : ''}`);

  heading('Performance overview');
  table(['Measure', 'Value', 'Details'], [
    ['Revenue', money(report.revenue), `${report.orderCount} orders | ${report.itemCount} items`],
    ['COGS', money(report.cogs), isFranchiseAdmin ? 'Branch GRN purchases' : 'Main branch and warehouse GRNs'],
    ['Gross profit', money(report.grossProfit), `${report.grossMarginPct.toFixed(1)}% margin`],
    ['Online sales', money(report.paymentSales.online), 'Deducted from cash available'],
    ['Card sales', money(report.paymentSales.card), 'Deducted from cash available'],
    ['Cash sales', money(report.paymentSales.cash), 'Before expenses'],
    ['Estimated cash in drawer', money(report.cashAvailable), 'Estimate; not a physical count'],
  ]);
  paragraph(`${isFranchiseAdmin ? 'This estimate excludes opening cash and other drawer movements' : 'This estimate includes the selected period\'s opening balance but excludes other drawer movements'}, and treats all expenses and estimated wastage as drawer deductions. It is not a physical cash count.${report.paymentSales.other !== 0 ? ` Sales using other payment methods (${money(report.paymentSales.other)}) are included.` : ''}`);

  heading('Cash in drawer calculation');
  if (!isFranchiseAdmin && openingBalance === null) {
    paragraph('No opening balance is saved for this period; the estimate uses Rs. 0.00.');
  }
  const cashRows = [
    ...(!isFranchiseAdmin ? [['Opening cash balance', money(openingBalance ?? 0)]] : []),
    [`Less: GRN purchases${isFranchiseAdmin ? '' : ' (main branch and warehouse)'}`, `- ${money(report.cogs)}`],
    [`Remaining opening cash${isFranchiseAdmin ? ' (opening cash excluded)' : ''}`, money(report.remainingOpeningBalance)],
    ['Total sales', money(report.revenue)],
    ['Less: expenses (including estimated wastage)', `- ${money(report.operatingExpenses)}`],
    ['Drawer gross profit: sales after expenses (before GRNs)', money(report.salesAfterExpenses)],
    ['Less: card sales', `- ${money(report.paymentSales.card)}`],
    ['Less: online sales', `- ${money(report.paymentSales.online)}`],
    ['Estimated cash in drawer', money(report.cashAvailable)],
  ];
  table(['Calculation', 'Amount'], cashRows);

  heading('Profit & Loss Statement');
  table(['Description', 'Amount'], [
    ['Gross sales (subtotal)', money(report.subtotal)],
    ['Less: discounts', `- ${money(report.discount)}`],
    ['Net revenue', money(report.revenue)],
    [`GRN purchases (${currentPeriod ? 'by recording time' : 'by purchase date'})`, `- ${money(report.cogs)}`],
    ['Gross profit', money(report.grossProfit)],
    ['Petty cash expenses', `- ${money(report.pettyTotal)}`],
    ['Material expenses', `- ${money(report.materialExpenseTotal)}`],
    ['Expenses', `- ${money(report.otherExpenseTotal)}`],
    ['Estimated wastage loss', `- ${money(report.wastageLoss)}`],
    ['Total operating expenses', `- ${money(report.operatingExpenses)}`],
    ['Total expenses (COGS + operating expenses)', `- ${money(report.totalExpenses)}`],
    ['Net profit (all sales - expenses)', money(report.netProfit)],
    ['Less: card sales', `- ${money(report.paymentSales.card)}`],
    ['Less: online sales', `- ${money(report.paymentSales.online)}`],
    ...(!isFranchiseAdmin ? [['Add: opening cash balance', money(openingBalance ?? 0)]] : []),
    ['Estimated cash available', money(report.cashAvailable)],
  ]);
  paragraph(`GRN totals include purchases for the selected period and ${isFranchiseAdmin ? 'branch' : 'main branch and warehouse'}. Wastage is deducted separately and may overlap with purchased stock.`);

  heading('Sales by payment method');
  const payments = Object.entries(report.paymentBreakdown).map(([method, info]) => [method, String(info.count), money(info.amount)]);
  table(['Payment method', 'Orders', 'Sales'], payments.length ? payments : [['No sales', '', '']]);

  heading('Sales by order type');
  table(['Order type', 'Orders', 'Sales'], Object.entries(report.orderTypeBreakdown).map(([type, info]) => [
    type === 'dinein' ? 'Dine In' : 'Take Away', String(info.count), money(info.amount),
  ]));

  heading('Top products by estimated profit');
  paragraph('Product estimates do not add up to GRN-based COGS.');
  table(['Product', 'Qty', 'Revenue', 'Estimated COGS', 'Estimated profit'],
    report.topProducts.length
      ? report.topProducts.map((item) => [item.name, String(item.qty), money(item.revenue), money(item.cogs), money(item.profit)])
      : [['No sales in this period', '', '', '', '']]);

  heading('Recipe-based COGS estimate');
  paragraph(`Selected sales x current admin recipes x the latest GRN price dated on or before ${toDate}. ${isFranchiseAdmin ? 'Prices use your branch GRNs.' : 'Prices use main-branch and warehouse GRNs.'} Prices and recipes can differ from those at the time of sale. This estimate does not change the report totals or cash drawer.`);
  if (recipeCostError) {
    paragraph(recipeCostError);
  } else if (!recipeCost) {
    paragraph('Recipe cost estimate unavailable.');
  } else if (!recipeCost.rows.length) {
    paragraph('No sales in this period.');
  } else {
    paragraph(`${recipeCost.incomplete ? 'Incomplete estimate - priced materials only' : 'Estimated recipe COGS'}: ${money(recipeCost.pricedTotal)}${recipeCost.incomplete ? '. Add recipes or compatible GRN prices for missing items; the actual total is unknown.' : ''}`);
    for (const product of recipeCost.rows) {
      heading(`${product.name} | ${product.quantity} sold`);
      if (!product.ingredients.length) {
        paragraph('No linked product or saved admin recipe; cost unavailable.');
        continue;
      }
      table(['Material', 'Per product', 'Total used', 'GRN unit price', 'Estimated cost'], product.ingredients.map((item) => [
        item.name,
        `${item.perProduct} ${item.unit}`,
        `${quantity(item.quantity)} ${item.unit}`,
        item.unitPrice === null
          ? item.ambiguousPrice
            ? 'Unavailable (conflicting prices in latest GRN)'
            : `Unavailable${item.purchaseUnit ? ` (GRN unit: ${item.purchaseUnit})` : ''}`
          : `Rs. ${quantity(item.unitPrice)} / ${item.unit}\n${item.grnNumber || 'GRN'} | ${item.purchaseDate} | ${item.purchaseBranch}`,
        item.cost === null ? 'Unavailable' : money(item.cost),
      ]));
      paragraph(`Product total: ${product.total === null ? 'Incomplete' : money(product.total)}`);
    }
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(110);
    doc.text(`Page ${page} of ${pages}`, width - margin, height - 8, { align: 'right' });
  }
  return doc;
}

export function reportPdfFilename(fromDate, toDate, currentPeriod) {
  return `profit-loss-${currentPeriod ? 'current-' : ''}${fromDate}${fromDate === toDate ? '' : `-to-${toDate}`}.pdf`;
}
