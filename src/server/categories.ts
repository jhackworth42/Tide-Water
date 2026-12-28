import { sql, withTx, type Query } from "./db";
import { badRequest, notFound } from "./errors";

export type Category = {
  category_id: string;
  name: string;
  group_name: string;
  kind: "expense" | "income" | "transfer";
  icon: string;
  color: string;
  is_fixed: boolean;
  archived: boolean;
  sort: number;
};
export type CategoryInput = Partial<Omit<Category, "category_id">>;

const FIELDS = ["name", "group_name", "kind", "icon", "color", "is_fixed", "archived", "sort"] as const;

export const listCategories = (q: Query = sql) =>
  q<Category>(`select category_id, ${FIELDS.join(", ")} from categories order by sort, name`);

export async function getCategory(id: string) {
  const c = (await listCategories()).find((x) => x.category_id === id);
  if (!c) throw notFound("Category");
  return c;
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "category";

export async function createCategory(input: CategoryInput & { name: string }, q: Query = sql): Promise<Category> {
  const all = await listCategories(q);
  if (all.some((c) => c.name.toLowerCase() === input.name.toLowerCase())) {
    throw badRequest(`There is already a category named "${input.name}"`);
  }
  let id = slug(input.name);
  for (let n = 2; all.some((c) => c.category_id === id); n++) id = `${slug(input.name)}-${n}`;
  const c: Category = {
    category_id: id, group_name: "Other", kind: "expense", icon: "circle", color: "#8b95a7",
    is_fixed: false, archived: false, sort: 95, ...input,
  };
  await q(
    `insert into categories (category_id, ${FIELDS.join(", ")}) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, ...FIELDS.map((f) => c[f])],
  );
  return c;
}

export async function updateCategory(id: string, input: CategoryInput) {
  const c = { ...(await getCategory(id)), ...input };
  await sql(
    `update categories set ${FIELDS.map((f, i) => `${f} = $${i + 2}`).join(", ")} where category_id = $1`,
    [id, ...FIELDS.map((f) => c[f])],
  );
  return c;
}

/** Deletes a category. Its transactions move to `move_to`, or become uncategorized. */
export async function deleteCategory(id: string, moveTo?: string) {
  await getCategory(id);
  if (moveTo === id) throw badRequest("Pick a different category to move transactions to");
  if (moveTo) await getCategory(moveTo);
  await withTx(async (q) => {
    if (moveTo) {
      await q("update transactions set category_id = $2 where category_id = $1", [id, moveTo]);
      await q("update transaction_splits set category_id = $2 where category_id = $1", [id, moveTo]);
      await q("update recurring_items set category_id = $2 where category_id = $1", [id, moveTo]);
      await q("update category_rules set set_category_id = $2 where set_category_id = $1", [id, moveTo]);
    }
    await q("delete from categories where category_id = $1", [id]);
  });
  return { deleted: id };
}
