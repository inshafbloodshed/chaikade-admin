export function calculatePurchaseProfit(revenue, purchases, operatingExpenses) {
  const cogs = purchases.reduce((sum, purchase) => sum + Number(purchase.total_amount || 0), 0);
  const grossProfit = revenue - cogs;
  const totalExpenses = cogs + operatingExpenses;

  return {
    cogs,
    grossProfit,
    totalExpenses,
    netProfit: revenue - totalExpenses,
  };
}

export function calculatePaymentSales(orders) {
  const sales = { cash: 0, online: 0, card: 0, other: 0 };
  for (const order of orders) {
    const method = (order.payment_method || 'Cash').trim().toLowerCase();
    const category = ['cash', 'online', 'card'].includes(method) ? method : 'other';
    sales[category] += Number(order.total || 0);
  }
  return sales;
}

export function calculateCashAvailable(orders, operatingExpenses, purchaseTotal = 0, openingBalance = 0) {
  const paymentSales = calculatePaymentSales(orders);
  const totalSales = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  const remainingOpeningBalance = openingBalance - purchaseTotal;
  const salesAfterExpenses = totalSales - operatingExpenses;
  return {
    paymentSales,
    remainingOpeningBalance,
    salesAfterExpenses,
    cashAvailable: remainingOpeningBalance + salesAfterExpenses - paymentSales.card - paymentSales.online,
  };
}
