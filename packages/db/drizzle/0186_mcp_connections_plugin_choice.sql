INSERT INTO `user_plugin_choices` (`plugin_id`, `removed_at`, `enabled`, `updated_at`)
SELECT 'bb--mcp-gateway', NULL, 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE COALESCE(
  (SELECT `value` FROM `system_experiments` WHERE `key` = 'mcpGateway'),
  (SELECT `value` = 'true' FROM `app_settings_values` WHERE `key` = 'earlyAdopter')
) = 1
ON CONFLICT (`plugin_id`) DO NOTHING;
