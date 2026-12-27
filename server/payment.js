/** Optional payment fields of the integration API: paymentMethod cash|credit, amount in ILS. */
export function invalidPayment({ paymentMethod, amount } = {}) {
  const errors = [];
  const hasAmount = amount != null && amount !== '';
  if (paymentMethod && !['cash', 'credit'].includes(paymentMethod)) {
    errors.push('paymentMethod (cash|credit) if provided');
  }
  if (hasAmount && !(Number(amount) > 0 && Number.isFinite(Number(amount)))) {
    errors.push('amount (positive number) if provided');
  }
  if (hasAmount && !paymentMethod) errors.push('paymentMethod (required with amount)');
  return errors;
}
