import { NextRequest } from "next/server";
import { parseId } from "@/lib/parse-id";
import { deleteTransaction, getTransaction, transferError, updateTransaction } from "@/lib/db/queries";
import { updateTransactionSchema } from "@/lib/db/schema";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = parseId((await params).id);
  if (id === null) return Response.json({ error: "Not found" }, { status: 404 });
  const body = await request.json();
  const parsed = updateTransactionSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const existing = await getTransaction(id);
  if (!existing) return Response.json({ error: "Not found" }, { status: 404 });
  const updated = { ...existing, ...parsed.data };
  if (updated.type === "transfer") {
    const error = await transferError(existing.accountId, updated, id);
    if (error) return Response.json({ error }, { status: 400 });
  }
  const txn = await updateTransaction(id, parsed.data);
  if (!txn) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(txn);
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = parseId((await params).id);
  if (id === null) return Response.json({ error: "Not found" }, { status: 404 });
  await deleteTransaction(id);
  return new Response(null, { status: 204 });
}
