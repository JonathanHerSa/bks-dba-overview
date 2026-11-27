import type { SupportedEngine } from '../../types/dba'
import {
  bigqueryAdapter,
  clickhouseAdapter,
  duckdbAdapter,
  redshiftAdapter,
  snowflakeAdapter,
  trinoAdapter,
} from './analytical'
import { firebirdAdapter, oracleAdapter } from './enterprise'
import { mariadbAdapter, mysqlAdapter } from './mysql'
import { cassandraAdapter, mongodbAdapter, redisAdapter, surrealdbAdapter } from './nosql'
import { postgresAdapter } from './postgresql'
import { libsqlAdapter, sqliteAdapter } from './sqlite'
import { sqlserverAdapter } from './sqlserver'
import type { EngineAdapter } from './types'

const ADAPTERS: Record<SupportedEngine, EngineAdapter> = {
  postgresql: postgresAdapter,
  redshift: redshiftAdapter,
  mysql: mysqlAdapter,
  mariadb: mariadbAdapter,
  sqlserver: sqlserverAdapter,
  sqlite: sqliteAdapter,
  libsql: libsqlAdapter,
  oracle: oracleAdapter,
  firebird: firebirdAdapter,
  clickhouse: clickhouseAdapter,
  duckdb: duckdbAdapter,
  snowflake: snowflakeAdapter,
  bigquery: bigqueryAdapter,
  trino: trinoAdapter,
  mongodb: mongodbAdapter,
  cassandra: cassandraAdapter,
  redis: redisAdapter,
  surrealdb: surrealdbAdapter,
}

export function getEngineAdapter(engine: SupportedEngine): EngineAdapter {
  return ADAPTERS[engine]
}

export type { EngineAdapter }
