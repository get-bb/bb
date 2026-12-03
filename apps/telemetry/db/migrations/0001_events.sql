CREATE TABLE IF NOT EXISTS telemetry.events
(
    id UUID,
    install_id String,
    event LowCardinality(String),
    timestamp DateTime64(3, 'UTC'),
    received_at DateTime64(3, 'UTC') DEFAULT now64(3),
    common String CODEC(ZSTD(3)),
    properties String CODEC(ZSTD(3)),
    country_code LowCardinality(String),
    region_code LowCardinality(String),
    region LowCardinality(String),
    city String,
    continent LowCardinality(String),
    timezone LowCardinality(String),
    app_version LowCardinality(String) MATERIALIZED JSONExtractString(common, 'app_version'),
    install_kind LowCardinality(String) MATERIALIZED JSONExtractString(common, 'install_kind'),
    source_origin LowCardinality(String) MATERIALIZED JSONExtractString(common, 'source_origin'),
    platform LowCardinality(String) MATERIALIZED JSONExtractString(common, 'platform'),
    arch LowCardinality(String) MATERIALIZED JSONExtractString(common, 'arch'),
    os_release LowCardinality(String) MATERIALIZED JSONExtractString(common, 'os_release'),
    node_version LowCardinality(String) MATERIALIZED JSONExtractString(common, 'node_version'),
    is_wsl Bool MATERIALIZED JSONExtractBool(common, 'is_wsl'),
    app_surface LowCardinality(String) MATERIALIZED JSONExtractString(properties, 'app_surface'),
    access_route LowCardinality(String) MATERIALIZED JSONExtractString(properties, 'access_route'),
    provider LowCardinality(String) MATERIALIZED JSONExtractString(properties, 'provider'),
    initiator LowCardinality(String) MATERIALIZED JSONExtractString(properties, 'initiator'),
    is_child_thread Bool MATERIALIZED JSONExtractBool(properties, 'is_child_thread'),
    message_source LowCardinality(String) MATERIALIZED JSONExtractString(properties, 'message_source')
)
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(timestamp)
ORDER BY (toDate(timestamp), event, install_id, id);
