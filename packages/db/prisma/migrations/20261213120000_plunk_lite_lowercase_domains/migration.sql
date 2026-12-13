-- Plunk Lite: domains are stored in lowercase, as DNS and AWS SES compare them.
--
-- Of each domain, whatever its case and whichever its project, at least one row ends up in lowercase:
-- those that already are, or else the verified one, or else the oldest. It cannot collide with another row:
-- one is only renamed when no other has that name yet. It stops on nothing, since a migration that
-- fails leaves the container unable to start.
UPDATE "domains" AS d
   SET "domain" = lower(btrim(d."domain"))
  FROM (
    SELECT DISTINCT ON (lower(btrim("domain"))) "id"
      FROM "domains"
     ORDER BY lower(btrim("domain")), ("domain" = lower(btrim("domain"))) DESC, "verified" DESC, "createdAt", "id"
  ) AS kept
 WHERE d."id" = kept."id" AND d."domain" <> lower(btrim(d."domain"));

-- The rows left over in the same project go: they are the same SES identity, nothing points to them,
-- and they could not be removed from the dashboard while the domain is in use. Those of another
-- project stay as they were: they receive nothing, and no new sender of that project passes the check.
DELETE FROM "domains" AS extra
 USING "domains" AS kept
 WHERE kept."projectId" = extra."projectId" AND kept."id" <> extra."id"
   AND kept."domain" = lower(btrim(extra."domain")) AND extra."domain" <> kept."domain";
