// Mounted Game receives BillingSummary from @opendesignai/contracts, which does not expose
// billingInterval (monthly vs annual), and mounted bundles forbid direct browser storage.
export function MonthlyToAnnualNudgeBar(_props: {
  artifactId: string;
  artifactKind: string;
  pageName?: string;
}) {
  return null;
}
