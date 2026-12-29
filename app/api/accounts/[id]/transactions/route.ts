import { NextRequest } from "next/server";
import { parseId } from "@/lib/parse-id";
import { accountExists, getTransactions, createTransaction, transferError } from "@/lib/db/queries";
import { insertTransactionSchema } from "@/lib/db/schema";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = parseId((await params).id);
  if (id === null) return Response.json({ error: "Not found" }, { status: 404 });
  const txns = await getTransactions(id);
  return Response.json(txns);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const id = parseId((await params).id);
  if (id === null) return Response.json({ error: "Not found" }, { status: 404 });
  const body = await request.json();
  const parsed = insertTransactionSchema.safeParse({ ...body, accountId: id });
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  if (!(await accountExists(id))) return Response.json({ error: "Not found" }, { status: 404 });
  if (parsed.data.type === "transfer") {
    const error = await transferError(id, parsed.data);
    if (error) return Response.json({ error }, { status: 400 });
  }
  const txn = await createTransaction(parsed.data);
  return Response.json(txn, { status: 201 });
}
