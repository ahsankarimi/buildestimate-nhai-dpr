import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { isRequestAuthenticatedSession } from "@/lib/public-demo";
import { handleValidationRouteError } from "@/modules/validation/route-helpers";
import { createCustomRuleSchema } from "@/modules/validation/schemas";
import {
  createCustomValidationRule,
  listValidationRules,
} from "@/modules/validation/service";

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const verificationFilter = url.searchParams.get("verificationStatus");
    const categoryFilter = url.searchParams.get("category");
    const rules = await listValidationRules(getDb());

    const filtered = rules.filter((r) => {
      if (verificationFilter && r.verificationStatus !== verificationFilter) return false;
      if (categoryFilter && r.checkCategory !== categoryFilter) return false;
      return true;
    });

    return jsonOk({ rules: filtered }, 200);
  } catch (error) {
    return handleValidationRouteError(error, "list validation rules");
  }
}

export async function POST(request: NextRequest) {
  if (!(await isRequestAuthenticatedSession(request))) {
    return jsonError(
      "Admin authentication required to create global validation rules.",
      401
    );
  }
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }

    const parsed = createCustomRuleSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        "Invalid engineering rule payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const created = await createCustomValidationRule(getDb(), parsed.data);
    return jsonOk({ rule: created }, 201);
  } catch (error) {
    return handleValidationRouteError(error, "create validation rule");
  }
}
