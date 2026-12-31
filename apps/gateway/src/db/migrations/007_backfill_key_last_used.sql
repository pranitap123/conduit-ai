-- last_used_at was never written before now. Without this, a key in daily use
-- would be shown as "Never used" and look safe to revoke.
UPDATE api_keys k SET last_used_at = r.last
FROM (SELECT api_key_id, max(created_at) AS last FROM requests GROUP BY api_key_id) r
WHERE r.api_key_id = k.id AND k.last_used_at IS NULL;
