import type { Job, SetTags } from "@/src/books/core";

/** The retag job a close enqueues (FUNCTIONAL §3.1): reimb:* off every document of an Expense, or one Bill's, plus addTags. */
export const retagJob = (on: { expenseId: string } | { billId: string; paperlessId: number }, addTags: SetTags["addTags"]): Job => ({
  name: "paperless.setTags",
  data: { ...on, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags },
});
