import { NextRequest } from "next/server";
import { parseId } from "@/lib/parse-id";
import { accountExists, getTransactions, createTransaction } from "@/lib/db/queries";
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
  const txn = await createTransaction(parsed.data as Parameters<typeof createTransaction>[0]);
  return Response.json(txn, { status: 201 });
}
