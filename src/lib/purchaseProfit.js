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
