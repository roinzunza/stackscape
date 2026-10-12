// Known building blocks: what a dependency, env var, hostname or container image points at.
import type { NodeKind, EdgeKind } from '../shared/graph.ts';

export interface Target {
  key: string;            // stable id suffix
  label: string;
  kind: NodeKind;
  platform?: string;      // puts a managed service on that platform's island
  tech?: string;
  protocol?: string;
  edge?: EdgeKind;
  inbound?: boolean;      // the target calls *us* (webhooks)
}

const T = (key: string, label: string, kind: NodeKind, extra: Partial<Target> = {}): Target =>
  ({ key, label, kind, ...extra });

export const POSTGRES = T('postgres', 'PostgreSQL', 'database', { tech: 'PostgreSQL', protocol: 'postgres', edge: 'data' });
export const MYSQL = T('mysql', 'MySQL', 'database', { tech: 'MySQL', protocol: 'mysql', edge: 'data' });
export const SQLITE = T('sqlite', 'SQLite', 'database', { tech: 'SQLite', protocol: 'file', edge: 'data' });
export const MONGO = T('mongodb', 'MongoDB', 'database', { tech: 'MongoDB', protocol: 'mongodb', edge: 'data' });
export const H2 = T('h2', 'H2 (embedded)', 'database', { tech: 'H2', protocol: 'file', edge: 'data' });
export const MSSQL = T('sqlserver', 'SQL Server', 'database', { tech: 'SQL Server', protocol: 'tds', edge: 'data' });
export const SQL = T('sql', 'SQL database', 'database', { tech: 'SQL', protocol: 'sql', edge: 'data' });
export const REDIS = T('redis', 'Redis', 'cache', { tech: 'Redis', protocol: 'redis', edge: 'data' });
export const MEMCACHED = T('memcached', 'Memcached', 'cache', { tech: 'Memcached', protocol: 'memcached', edge: 'data' });
export const RABBIT = T('rabbitmq', 'RabbitMQ', 'queue', { tech: 'RabbitMQ', protocol: 'amqp', edge: 'async' });
export const KAFKA = T('kafka', 'Kafka', 'queue', { tech: 'Kafka', protocol: 'kafka', edge: 'async' });
export const NATS = T('nats', 'NATS', 'queue', { tech: 'NATS', protocol: 'nats', edge: 'async' });
export const ELASTIC = T('elasticsearch', 'Elasticsearch', 'database', { tech: 'Elasticsearch', protocol: 'https', edge: 'data' });
export const S3 = T('s3', 'S3', 'storage', { tech: 'S3', protocol: 'https', edge: 'data' });
export const SQS = T('sqs', 'SQS', 'queue', { tech: 'SQS', protocol: 'https', edge: 'async' });
export const DYNAMO = T('dynamodb', 'DynamoDB', 'database', { tech: 'DynamoDB', protocol: 'https', edge: 'data' });

const ext = (key: string, label: string, extra: Partial<Target> = {}) => T(key, label, 'external', { protocol: 'https', edge: 'sync', ...extra });
export const SAAS = {
  stripe: ext('stripe', 'Stripe'), revenuecat: ext('revenuecat', 'RevenueCat'), sentry: ext('sentry', 'Sentry'),
  posthog: ext('posthog', 'PostHog'), segment: ext('segment', 'Segment'), mixpanel: ext('mixpanel', 'Mixpanel'),
  amplitude: ext('amplitude', 'Amplitude'), datadog: ext('datadog', 'Datadog'), newrelic: ext('newrelic', 'New Relic'),
  clerk: ext('clerk', 'Clerk'), auth0: ext('auth0', 'Auth0'), firebase: ext('firebase', 'Firebase'),
  supabase: ext('supabase', 'Supabase'), twilio: ext('twilio', 'Twilio'), sendgrid: ext('sendgrid', 'SendGrid'),
  resend: ext('resend', 'Resend'), postmark: ext('postmark', 'Postmark'), mailgun: ext('mailgun', 'Mailgun'),
  openai: ext('openai', 'OpenAI API'), anthropic: ext('anthropic', 'Claude API'), algolia: ext('algolia', 'Algolia'),
  cloudinary: ext('cloudinary', 'Cloudinary'), pusher: ext('pusher', 'Pusher'), ably: ext('ably', 'Ably'),
  expoPush: ext('expo-push', 'Expo Push'), onesignal: ext('onesignal', 'OneSignal'), slack: ext('slack', 'Slack'),
  googleMaps: ext('google-maps', 'Google Maps'), mapbox: ext('mapbox', 'Mapbox'), plaid: ext('plaid', 'Plaid'),
  github: ext('github-api', 'GitHub API'), launchdarkly: ext('launchdarkly', 'LaunchDarkly'),
  easypost: ext('easypost', 'EasyPost'), trumpia: ext('trumpia', 'Trumpia (SMS)'),
  googleSignIn: ext('google-sign-in', 'Google Sign-In'), appleSignIn: ext('apple-sign-in', 'Sign in with Apple'),
  shippo: ext('shippo', 'Shippo'),
  r2: T('r2', 'Cloudflare R2', 'storage', { tech: 'R2', protocol: 's3', edge: 'data', platform: 'Cloudflare' }),
  upstash: T('upstash', 'Upstash Redis', 'cache', { tech: 'Redis', protocol: 'https', edge: 'data' }),
  neon: T('neon', 'Neon Postgres', 'database', { tech: 'PostgreSQL', protocol: 'postgres', edge: 'data' }),
  planetscale: T('planetscale', 'PlanetScale', 'database', { tech: 'MySQL', protocol: 'mysql', edge: 'data' }),
};

/** npm / PyPI / crates / Go module / Maven coordinate -> target. Prefix match when the key ends with '*'. */
export const DEPS: Record<string, Target> = {
  'pg': POSTGRES, 'postgres': POSTGRES, 'pg-promise': POSTGRES, '@neondatabase/serverless': SAAS.neon, 'psycopg2': POSTGRES,
  'psycopg2-binary': POSTGRES, 'psycopg': POSTGRES, 'asyncpg': POSTGRES, 'tokio-postgres': POSTGRES, 'github.com/lib/pq': POSTGRES,
  'github.com/jackc/pgx*': POSTGRES, 'mysql2': MYSQL, 'mysql': MYSQL, 'pymysql': MYSQL, 'mysqlclient': MYSQL,
  '@planetscale/database': SAAS.planetscale, 'better-sqlite3': SQLITE, 'sqlite3': SQLITE, 'expo-sqlite': SQLITE,
  'mongodb': MONGO, 'mongoose': MONGO, 'pymongo': MONGO, 'motor': MONGO, 'go.mongodb.org/mongo-driver*': MONGO,
  '@prisma/client': SQL, 'sequelize': SQL, 'typeorm': SQL, 'knex': SQL, 'drizzle-orm': SQL, 'sqlalchemy': SQL,
  'django': SQL, 'sqlx': SQL, 'diesel': SQL, 'sea-orm': SQL, 'gorm.io/gorm': SQL,
  'redis': REDIS, 'ioredis': REDIS, '@redis/client': REDIS, 'bullmq': REDIS, 'bull': REDIS, 'bee-queue': REDIS,
  'rq': REDIS, 'github.com/redis/go-redis*': REDIS, 'github.com/go-redis/redis*': REDIS, '@upstash/redis': SAAS.upstash,
  'memjs': MEMCACHED, 'pymemcache': MEMCACHED, 'amqplib': RABBIT, 'pika': RABBIT, 'aio-pika': RABBIT, 'lapin': RABBIT,
  'kafkajs': KAFKA, 'confluent-kafka': KAFKA, 'kafka-python': KAFKA, 'rdkafka': KAFKA, 'nats': NATS, 'nats-py': NATS,
  '@elastic/elasticsearch': ELASTIC, 'elasticsearch': ELASTIC, '@aws-sdk/client-s3': S3, 'aws-sdk': S3,
  '@aws-sdk/client-sqs': SQS, '@aws-sdk/client-dynamodb': DYNAMO, '@aws-sdk/lib-dynamodb': DYNAMO,
  'stripe': SAAS.stripe, '@stripe/stripe-js': SAAS.stripe, '@stripe/stripe-react-native': SAAS.stripe,
  'react-native-purchases': SAAS.revenuecat, '@revenuecat/purchases-js': SAAS.revenuecat,
  '@sentry/*': SAAS.sentry, 'sentry-sdk': SAAS.sentry, 'sentry': SAAS.sentry, 'posthog-js': SAAS.posthog,
  'posthog-node': SAAS.posthog, 'posthog-react-native': SAAS.posthog, 'posthog': SAAS.posthog,
  '@segment/*': SAAS.segment, 'mixpanel': SAAS.mixpanel, 'mixpanel-browser': SAAS.mixpanel, '@amplitude/*': SAAS.amplitude,
  'dd-trace': SAAS.datadog, 'datadog': SAAS.datadog, 'newrelic': SAAS.newrelic, '@clerk/*': SAAS.clerk,
  'auth0': SAAS.auth0, '@auth0/*': SAAS.auth0, 'react-native-auth0': SAAS.auth0, 'firebase': SAAS.firebase,
  'firebase-admin': SAAS.firebase, '@react-native-firebase/*': SAAS.firebase, '@supabase/supabase-js': SAAS.supabase,
  'supabase': SAAS.supabase, 'twilio': SAAS.twilio, '@sendgrid/mail': SAAS.sendgrid, 'sendgrid': SAAS.sendgrid,
  'resend': SAAS.resend, 'postmark': SAAS.postmark, 'mailgun.js': SAAS.mailgun, 'openai': SAAS.openai,
  '@anthropic-ai/sdk': SAAS.anthropic, 'anthropic': SAAS.anthropic, 'algoliasearch': SAAS.algolia,
  'cloudinary': SAAS.cloudinary, 'pusher': SAAS.pusher, 'pusher-js': SAAS.pusher, 'ably': SAAS.ably,
  'expo-server-sdk': SAAS.expoPush, 'onesignal-node': SAAS.onesignal, 'react-native-onesignal': SAAS.onesignal,
  '@slack/web-api': SAAS.slack, '@slack/bolt': SAAS.slack, '@googlemaps/google-maps-services-js': SAAS.googleMaps,
  'react-native-maps': SAAS.googleMaps, 'mapbox-gl': SAAS.mapbox, '@rnmapbox/maps': SAAS.mapbox, 'plaid': SAAS.plaid,
  '@octokit/*': SAAS.github, 'aws-sdk-s3': S3, 'rusoto_s3': S3, 'boto3': S3, 'async-stripe': SAAS.stripe,
  'deadpool-redis': REDIS, 'bb8-redis': REDIS, 'fred': REDIS, '@react-native-google-signin/google-signin': SAAS.googleSignIn,
  'expo-apple-authentication': SAAS.appleSignIn, '@invertase/react-native-apple-authentication': SAAS.appleSignIn,
  'expo-notifications': SAAS.expoPush, '@easypost/api': SAAS.easypost, 'easypost': SAAS.easypost, 'shippo': SAAS.shippo,
  'spm:purchases-ios': SAAS.revenuecat, 'spm:purchases-ios-spm': SAAS.revenuecat, 'spm:sentry-cocoa': SAAS.sentry,
  'spm:googlesignin-ios': SAAS.googleSignIn, 'spm:stripe-ios': SAAS.stripe, 'spm:stripe-ios-spm': SAAS.stripe,
  'spm:firebase-ios-sdk': SAAS.firebase, 'spm:posthog-ios': SAAS.posthog, 'spm:supabase-swift': SAAS.supabase, 'launchdarkly-node-server-sdk': SAAS.launchdarkly, '@launchdarkly/*': SAAS.launchdarkly,
  'sidekiq': REDIS, 'resque': REDIS, 'mongoid': MONGO, 'sentry-ruby': SAAS.sentry, 'sentry-rails': SAAS.sentry,
  'predis/predis': REDIS, 'mongodb/mongodb': MONGO, 'aws/aws-sdk-php': S3, 'stripe/stripe-php': SAAS.stripe, 'sentry/*': SAAS.sentry,
  'Npgsql*': POSTGRES, 'Pomelo.EntityFrameworkCore.MySql': MYSQL, 'MySqlConnector': MYSQL, 'MySql.Data': MYSQL,
  'Microsoft.EntityFrameworkCore.Sqlite': SQLITE, 'Microsoft.Data.Sqlite': SQLITE, 'Microsoft.EntityFrameworkCore.SqlServer': MSSQL,
  'Microsoft.Data.SqlClient': MSSQL, 'Microsoft.EntityFrameworkCore': SQL, 'Dapper': SQL, 'StackExchange.Redis': REDIS,
  'MongoDB.Driver': MONGO, 'Confluent.Kafka': KAFKA, 'RabbitMQ.Client': RABBIT, 'MassTransit.RabbitMQ': RABBIT, 'AWSSDK.S3': S3,
  'AWSSDK.SQS': SQS, 'AWSSDK.DynamoDBv2': DYNAMO, 'Stripe.net': SAAS.stripe, 'Sentry*': SAAS.sentry, 'Twilio': SAAS.twilio, 'SendGrid': SAAS.sendgrid,
  'com.google.firebase:*': SAAS.firebase, 'com.stripe:stripe-android': SAAS.stripe, 'com.revenuecat.purchases:*': SAAS.revenuecat,
  'com.google.android.gms:play-services-maps': SAAS.googleMaps, 'com.google.android.gms:play-services-auth': SAAS.googleSignIn,
  'com.mapbox.maps:*': SAAS.mapbox, 'com.onesignal:*': SAAS.onesignal, 'com.posthog:*': SAAS.posthog, 'androidx.room:room-runtime': SQLITE,
  // Elixir (hex)
  'hex:postgrex': POSTGRES, 'hex:myxql': MYSQL, 'hex:ecto_sqlite3': SQLITE, 'hex:ecto_sql': SQL, 'hex:redix': REDIS,
  'hex:mongodb_driver': MONGO, 'hex:amqp': RABBIT, 'hex:broadway_rabbitmq': RABBIT, 'hex:broadway_kafka': KAFKA, 'hex:brod': KAFKA,
  'hex:kaffe': KAFKA, 'hex:ex_aws_s3': S3, 'hex:ex_aws_sqs': SQS, 'hex:ex_aws_dynamo': DYNAMO, 'hex:stripity_stripe': SAAS.stripe,
  'hex:sentry': SAAS.sentry, 'hex:gnat': NATS, 'hex:elasticsearch': ELASTIC,
  // Scala (sbt, Scala version suffix removed)
  'org.tpolecat:doobie-postgres': POSTGRES, 'com.augustnagro:magnum*': SQL, 'org.flywaydb:flyway-database-postgresql': POSTGRES, 'org.flywaydb:flyway-mysql': MYSQL, 'org.tpolecat:skunk-core': POSTGRES, 'com.typesafe.slick:slick': SQL,
  'io.getquill:quill-jdbc*': SQL, 'org.playframework:play-slick': SQL, 'com.typesafe.play:play-slick': SQL, 'org.scalikejdbc:scalikejdbc': SQL,
  'dev.profunktor:redis4cats-effects': REDIS, 'com.github.fd4s:fs2-kafka': KAFKA, 'org.mongodb.scala:*': MONGO, 'org.reactivemongo:*': MONGO,
  // Clojure
  'com.github.seancorfield:next.jdbc': SQL, 'seancorfield:next.jdbc': SQL, 'org.clojure:java.jdbc': SQL, 'hikari-cp:hikari-cp': SQL,
  'com.taoensso:carmine': REDIS, 'com.novemberain:monger': MONGO, 'com.novemberain:langohr': RABBIT,
  // Dart / Flutter (pub)
  'pub:firebase_*': SAAS.firebase, 'pub:cloud_firestore': SAAS.firebase, 'pub:supabase_flutter': SAAS.supabase, 'pub:supabase': SAAS.supabase,
  'pub:sentry_flutter': SAAS.sentry, 'pub:sentry': SAAS.sentry, 'pub:flutter_stripe': SAAS.stripe, 'pub:purchases_flutter': SAAS.revenuecat,
  'pub:google_sign_in': SAAS.googleSignIn, 'pub:sign_in_with_apple': SAAS.appleSignIn, 'pub:google_maps_flutter': SAAS.googleMaps,
  'pub:mapbox_maps_flutter': SAAS.mapbox, 'pub:onesignal_flutter': SAAS.onesignal, 'pub:posthog_flutter': SAAS.posthog,
  'pub:mixpanel_flutter': SAAS.mixpanel, 'pub:sqflite': SQLITE, 'pub:drift': SQLITE, 'pub:postgres': POSTGRES, 'pub:redis': REDIS,
  // C / C++ (CMake, vcpkg, Conan, Meson names)
  'cpp:postgresql': POSTGRES, 'cpp:libpq': POSTGRES, 'cpp:libpqxx': POSTGRES, 'cpp:pqxx': POSTGRES, 'cpp:mysql': MYSQL,
  'cpp:libmysql': MYSQL, 'cpp:libmysqlclient': MYSQL, 'cpp:mysqlclient': MYSQL, 'cpp:libmariadb': MYSQL, 'cpp:mysql-connector-cpp': MYSQL,
  'cpp:sqlite3': SQLITE, 'cpp:sqlite': SQLITE, 'cpp:sqlitecpp': SQLITE, 'cpp:hiredis': REDIS, 'cpp:redis++': REDIS,
  'cpp:redis-plus-plus': REDIS, 'cpp:librdkafka': KAFKA, 'cpp:rdkafka': KAFKA, 'cpp:rdkafka++': KAFKA, 'cpp:cppkafka': KAFKA,
  'cpp:modern-cpp-kafka': KAFKA, 'cpp:mongo-cxx-driver': MONGO, 'cpp:mongocxx': MONGO, 'cpp:amqp-cpp': RABBIT, 'cpp:amqpcpp': RABBIT,
  'cpp:rabbitmq-c': RABBIT, 'cpp:sentry-native': SAAS.sentry, 'cpp:sentry': SAAS.sentry, 'cpp:cnats': NATS, 'cpp:nats': NATS,
  'com.h2database:h2': H2, 'com.microsoft.sqlserver:mssql-jdbc': MSSQL,
  'sqlmodel': SQL, 'gorm.io/driver/postgres': POSTGRES, 'gorm.io/driver/mysql': MYSQL, 'gorm.io/driver/sqlite': SQLITE,
  'github.com/mattn/go-sqlite3': SQLITE, 'modernc.org/sqlite': SQLITE, 'github.com/go-sql-driver/mysql': MYSQL,
  'github.com/jmoiron/sqlx': SQL, 'entgo.io/ent': SQL, 'github.com/stripe/stripe-go*': SAAS.stripe, 'github.com/getsentry/sentry-go': SAAS.sentry,
  'github.com/aws/aws-sdk-go-v2/service/s3': S3, 'github.com/aws/aws-sdk-go-v2/service/sqs': SQS, 'github.com/segmentio/kafka-go': KAFKA,
  'github.com/rabbitmq/amqp091-go': RABBIT, 'github.com/nats-io/nats.go': NATS,
  'org.postgresql:postgresql': POSTGRES, 'com.mysql:mysql-connector-j': MYSQL, 'mysql:mysql-connector-java': MYSQL,
  'org.mariadb.jdbc:mariadb-java-client': MYSQL, 'org.xerial:sqlite-jdbc': SQLITE, 'org.mongodb:*': MONGO,
  'org.springframework.boot:spring-boot-starter-data-mongodb*': MONGO, 'org.springframework.boot:spring-boot-starter-data-jpa': SQL,
  'org.springframework.boot:spring-boot-starter-jdbc': SQL, 'org.hibernate.orm:hibernate-core': SQL, 'org.jooq:jooq': SQL,
  'org.springframework.boot:spring-boot-starter-data-redis*': REDIS, 'redis.clients:jedis': REDIS, 'io.lettuce:lettuce-core': REDIS,
  'org.redisson:*': REDIS, 'org.springframework.kafka:spring-kafka': KAFKA, 'org.apache.kafka:kafka-clients': KAFKA,
  'org.springframework.boot:spring-boot-starter-amqp': RABBIT, 'com.rabbitmq:amqp-client': RABBIT,
  'org.springframework.boot:spring-boot-starter-data-elasticsearch': ELASTIC, 'co.elastic.clients:elasticsearch-java': ELASTIC,
  'software.amazon.awssdk:s3': S3, 'com.amazonaws:aws-java-sdk-s3': S3, 'software.amazon.awssdk:sqs': SQS,
  'software.amazon.awssdk:dynamodb*': DYNAMO, 'com.stripe:stripe-java': SAAS.stripe, 'io.sentry:*': SAAS.sentry,
  'com.twilio.sdk:twilio': SAAS.twilio, 'com.sendgrid:sendgrid-java': SAAS.sendgrid, 'com.google.firebase:firebase-admin': SAAS.firebase,
  'com.openai:openai-java': SAAS.openai, 'com.anthropic:anthropic-java': SAAS.anthropic,
};

export const CONFIG_KEYS: [RegExp, Target][] = [
  [/^\s*adapter:\s*["']?(postgresql|postgis)/, POSTGRES], [/^\s*adapter:\s*["']?(mysql2|trilogy)/, MYSQL], [/^\s*adapter:\s*["']?sqlite3/, SQLITE],
  [/PostgresProfile|org\.postgresql\.Driver/, POSTGRES], [/MySQLProfile|com\.mysql\.(cj\.)?jdbc\.Driver/, MYSQL], [/H2Profile|org\.h2\.Driver/, H2],
  [/^\s*adapter:\s*Ecto\.Adapters\.Postgres/, POSTGRES], [/^\s*adapter:\s*Ecto\.Adapters\.MyXQL/, MYSQL], [/^\s*adapter:\s*Ecto\.Adapters\.SQLite3/, SQLITE],
  [/^\s*spring\.(data\.)?redis\./, REDIS], [/^\s*spring\.kafka\.bootstrap-servers/, KAFKA],
  [/^\s*spring\.rabbitmq\.(host|addresses)/, RABBIT], [/^\s*spring\.elasticsearch\.uris/, ELASTIC],
];

/** Env var name patterns -> target. Checked in order. */
export const ENV_PATTERNS: [RegExp, Target][] = [
  [/^(DATABASE|DB|POSTGRES|PG)_?(URL|URI|HOST|PRISMA_URL|URL_NON_POOLING)$|^PG(HOST|DATABASE)$/, SQL],
  [/^MYSQL_(URL|HOST)$/, MYSQL], [/^MONGO(DB)?_(URL|URI|HOST)$/, MONGO],
  [/^(REDIS|KV|CACHE)_(URL|HOST|URI|TLS_URL)$/, REDIS], [/^UPSTASH_REDIS/, SAAS.upstash],
  [/^(AMQP|RABBITMQ|RABBIT)_(URL|HOST|URI)$/, RABBIT], [/^KAFKA_(BROKERS?|BOOTSTRAP|URL)/, KAFKA],
  [/^R2_/, SAAS.r2], [/^(S3|AWS_S3|BUCKET)_/, S3], [/^SQS_/, SQS],
  [/^EASYPOST_/, SAAS.easypost], [/^TRUMPIA_/, SAAS.trumpia], [/^SHIPPO_/, SAAS.shippo],
  [/^GOOGLE_(CLIENT_ID|CLIENT_SECRET|OAUTH)/, SAAS.googleSignIn], [/^APPLE_(SIGN_IN|SERVICE_ID|TEAM_ID|KEY_ID)/, SAAS.appleSignIn],
  [/^STRIPE_/, SAAS.stripe], [/^(REVENUECAT|RC)_/, SAAS.revenuecat], [/^(EXPO_PUBLIC_)?REVENUECAT/, SAAS.revenuecat],
  [/SENTRY_DSN$/, SAAS.sentry], [/^(NEXT_PUBLIC_|EXPO_PUBLIC_)?POSTHOG_/, SAAS.posthog], [/^CLERK_/, SAAS.clerk],
  [/^AUTH0_/, SAAS.auth0], [/^(NEXT_PUBLIC_|EXPO_PUBLIC_)?FIREBASE_/, SAAS.firebase],
  [/^(NEXT_PUBLIC_|EXPO_PUBLIC_)?SUPABASE_/, SAAS.supabase], [/^TWILIO_/, SAAS.twilio], [/^SENDGRID_/, SAAS.sendgrid],
  [/^RESEND_/, SAAS.resend], [/^OPENAI_/, SAAS.openai], [/^ANTHROPIC_/, SAAS.anthropic], [/^ALGOLIA_/, SAAS.algolia],
  [/^SLACK_(WEBHOOK|BOT|TOKEN)/, SAAS.slack], [/^(GOOGLE_MAPS|MAPS)_API/, SAAS.googleMaps], [/^MAPBOX_/, SAAS.mapbox],
  [/^DD_(API_KEY|SITE)$/, SAAS.datadog], [/^ONESIGNAL_/, SAAS.onesignal], [/^EXPO_ACCESS_TOKEN$/, SAAS.expoPush],
];

/** Hostname -> target (suffix match). */
export const HOSTS: [string, Target][] = [
  ['api.easypost.com', SAAS.easypost], ['api.trumpia.com', SAAS.trumpia],
  ['appleid.apple.com', SAAS.appleSignIn],
  ['accounts.google.com', SAAS.googleSignIn], ['oauth2.googleapis.com', SAAS.googleSignIn], ['www.googleapis.com', SAAS.googleSignIn],
  ['api.goshippo.com', SAAS.shippo],
  ['r2.cloudflarestorage.com', SAAS.r2],
  ['api.stripe.com', SAAS.stripe], ['stripe.com', SAAS.stripe], ['api.revenuecat.com', SAAS.revenuecat],
  ['revenuecat.com', SAAS.revenuecat], ['sentry.io', SAAS.sentry], ['ingest.sentry.io', SAAS.sentry],
  ['posthog.com', SAAS.posthog], ['segment.io', SAAS.segment], ['api.mixpanel.com', SAAS.mixpanel],
  ['clerk.com', SAAS.clerk], ['auth0.com', SAAS.auth0], ['firebaseio.com', SAAS.firebase],
  ['googleapis.com', T('google-apis', 'Google APIs', 'external', { protocol: 'https', edge: 'sync' })],
  ['supabase.co', SAAS.supabase], ['api.twilio.com', SAAS.twilio], ['api.sendgrid.com', SAAS.sendgrid],
  ['api.resend.com', SAAS.resend], ['api.openai.com', SAAS.openai], ['api.anthropic.com', SAAS.anthropic],
  ['algolia.net', SAAS.algolia], ['hooks.slack.com', SAAS.slack], ['slack.com', SAAS.slack],
  ['exp.host', SAAS.expoPush], ['api.mapbox.com', SAAS.mapbox], ['api.github.com', SAAS.github],
  ['upstash.io', SAAS.upstash], ['neon.tech', SAAS.neon], ['amazonaws.com', T('aws', 'AWS API', 'external', { protocol: 'https', edge: 'sync' })],
];

export const IGNORE_HOSTS = [
  'localhost', 'example.com', 'example.org', 'github.com', 'githubusercontent.com', 'npmjs.com', 'npmjs.org',
  'w3.org', 'schema.org', 'json-schema.org', 'mozilla.org', 'reactjs.org', 'react.dev', 'expo.dev', 'docs.expo.dev',
  'fonts.googleapis.com', 'fonts.gstatic.com', 'stackoverflow.com', 'wikipedia.org', 'apache.org', 'opensource.org',
  'creativecommons.org', 'gnu.org', 'microsoft.com', 'apple.com', 'developer.apple.com', 'android.com',
  'google.com', 'gstatic.com', 'cloudflare.com', 'railway.app', 'railway.com', 'vercel.com', 'nodejs.org',
  'python.org', 'pypi.org', 'rust-lang.org', 'crates.io', 'docs.rs', 'golang.org', 'go.dev', 'pkg.go.dev',
  'typescriptlang.org', 'shields.io', 'img.shields.io', 'twitter.com', 'x.com', 'youtube.com', 'medium.com',
  'gravatar.com', 'unpkg.com', 'jsdelivr.net', 'cdnjs.cloudflare.com', 'goo.gl', 'bit.ly', 'svg', 'png', 'jpg',
  'gitlab.com', 'bitbucket.org', 'docker.com', 'docker.io', 'hub.docker.com', 'gcr.io', 'ghcr.io', 'k8s.io',
  'kubernetes.io', 'istio.io', 'helm.sh', 'terraform.io', 'hashicorp.com', 'grafana.com', 'prometheus.io',
  // XML namespaces and schema URIs: identifiers, never called over the network
  'sitemaps.org', 'purl.org', 'ogp.me', 'xmlpull.org', 'schemas.android.com', 'schemas.microsoft.com', 'schemas.openxmlformats.org', 'ns.adobe.com',
];

/** Hosting suffixes: a URL to one of these points at a deployed service of ours. */
export const PLATFORM_HOSTS: [string, string][] = [
  ['up.railway.app', 'Railway'], ['railway.internal', 'Railway'], ['workers.dev', 'Cloudflare'], ['pages.dev', 'Cloudflare'],
  ['vercel.app', 'Vercel'], ['fly.dev', 'Fly.io'], ['herokuapp.com', 'Heroku'], ['onrender.com', 'Render'],
  ['netlify.app', 'Netlify'], ['run.app', 'Google Cloud Run'], ['azurewebsites.net', 'Azure'],
];

/** Container image -> target (substring match on the image repository name). */
export const IMAGES: [RegExp, Target][] = [
  [/(^|\/)(postgres|postgis|timescaledb|pgvector|supabase\/postgres)/, POSTGRES], [/(^|\/)(mysql|mariadb|percona)/, MYSQL],
  [/(^|\/)mongo/, MONGO], [/(^|\/)(redis|valkey|keydb|dragonfly)/, REDIS], [/(^|\/)memcached/, MEMCACHED],
  [/(^|\/)clickhouse/, T('clickhouse', 'ClickHouse', 'database', { tech: 'ClickHouse', protocol: 'clickhouse', edge: 'data' })],
  [/(^|\/)(cassandra|scylla)/, T('cassandra', 'Cassandra', 'database', { tech: 'Cassandra', protocol: 'cql', edge: 'data' })],
  [/(^|\/)neo4j/, T('neo4j', 'Neo4j', 'database', { tech: 'Neo4j', protocol: 'bolt', edge: 'data' })],
  [/(^|\/)influxdb/, T('influxdb', 'InfluxDB', 'database', { tech: 'InfluxDB', protocol: 'https', edge: 'data' })],
  [/(^|\/)(qdrant|weaviate|milvus|chroma)/, T('vector-db', 'Vector database', 'database', { tech: 'Vector DB', protocol: 'https', edge: 'data' })],
  [/(^|\/)(meilisearch|typesense)/, T('search', 'Search engine', 'database', { tech: 'Search', protocol: 'https', edge: 'data' })],
  [/(^|\/)seaweedfs/, S3],
  [/(^|\/)rabbitmq/, RABBIT], [/(kafka|redpanda)/, KAFKA], [/(^|\/)nats/, NATS],
  [/(^|\/)(elasticsearch|opensearch)/, ELASTIC], [/(^|\/)minio/, S3],
  [/(^|\/)(localstack)/, T('localstack', 'LocalStack (AWS)', 'storage', { protocol: 'https', edge: 'data' })],
  [/(^|\/)(nginx|traefik|caddy|envoy|haproxy|kong)/, T('proxy', 'Reverse proxy', 'edge', { protocol: 'https', edge: 'sync' })],
];

export const SERVER_DEPS = [
  'express', 'fastify', 'koa', 'hono', '@hono/node-server', '@nestjs/core', '@trpc/server', 'apollo-server',
  '@apollo/server', 'graphql-yoga', 'restify', '@hapi/hapi', 'elysia', 'socket.io', 'ws', 'h3', 'nitropack',
  'flask', 'fastapi', 'django', 'uvicorn', 'gunicorn', 'starlette', 'aiohttp', 'sanic', 'litestar',
  'axum', 'actix-web', 'rocket', 'warp', 'poem', 'tide', 'tonic',
  'github.com/gin-gonic/gin', 'github.com/labstack/echo*', 'github.com/gofiber/fiber*', 'github.com/go-chi/chi*',
  'github.com/gorilla/mux', 'google.golang.org/grpc', 'grpcio', '@grpc/grpc-js',
  'org.springframework.boot:spring-boot-starter-web*', 'io.ktor:ktor-server*', 'io.micronaut:micronaut-http-server*',
  'rails', 'sinatra', 'hanami', 'roda', 'grape', 'laravel/framework', 'symfony/framework-bundle', 'slim/slim', 'sdk:web',
  'com.softwaremill.sttp.tapir:tapir-netty-server*', 'com.softwaremill.sttp.tapir:tapir-http4s-server*', 'com.softwaremill.sttp.tapir:tapir-pekko-http-server*',
  'com.softwaremill.sttp.tapir:tapir-akka-http-server*', 'com.softwaremill.sttp.tapir:tapir-zio-http-server*', 'com.softwaremill.sttp.tapir:tapir-vertx-server*',
  'hex:phoenix', 'hex:plug_cowboy', 'hex:bandit', 'com.typesafe.akka:akka-http', 'org.apache.pekko:pekko-http',
  'org.http4s:http4s-ember-server', 'org.http4s:http4s-blaze-server', 'org.http4s:http4s-netty-server', 'dev.zio:zio-http', 'play:framework',
  'com.twitter:finatra-http-server', 'com.lihaoyi:cask', 'ring:ring', 'ring:ring-jetty-adapter', 'info.sunng:ring-jetty9-adapter',
  'http-kit:http-kit', 'aleph:aleph', 'io.pedestal:pedestal.service', 'pub:shelf', 'pub:dart_frog', 'pub:serverpod',
  'cpp:drogon', 'cpp:crow', 'cpp:pistache', 'cpp:cpp-httplib', 'cpp:httplib', 'cpp:oatpp', 'cpp:restbed', 'cpp:cpprestsdk', 'cpp:grpc', 'cpp:userver',
  'io.quarkus:quarkus-rest*', 'io.quarkus:quarkus-resteasy*', 'io.javalin:javalin', 'io.vertx:vertx-web',
];
export const WORKER_DEPS = ['hex:broadway', 'sidekiq', 'resque', 'good_job', 'sdk:worker', 'celery', 'dramatiq', 'arq', 'rq', 'node-cron', 'agenda', 'graphile-worker', 'temporalio', '@temporalio/worker'];
export const WEB_CLIENT_DEPS = ['react-dom', 'vue', 'svelte', '@angular/core', 'solid-js', 'preact', 'astro', '@remix-run/react', 'nuxt'];
export const MOBILE_DEPS = ['expo', 'react-native'];

export function matchDep(name: string): Target | undefined {
  if (DEPS[name]) return DEPS[name];
  for (const [k, v] of Object.entries(DEPS)) if (k.endsWith('*') && name.startsWith(k.slice(0, -1))) return v;
  return undefined;
}
export function hasDep(deps: Set<string>, list: string[]): string | undefined {
  for (const d of list) {
    if (d.endsWith('*')) { const p = d.slice(0, -1); for (const x of deps) if (x.startsWith(p)) return x; }
    else if (deps.has(d)) return d;
  }
  return undefined;
}
export function matchHost(host: string): Target | undefined {
  for (const [suffix, t] of HOSTS) if (host === suffix || host.endsWith('.' + suffix)) return t;
  return undefined;
}
export function isIgnoredHost(host: string): boolean {
  if (!host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return true;
  return IGNORE_HOSTS.some(s => host === s || host.endsWith('.' + s));
}
export function platformOfHost(host: string): string | undefined {
  for (const [s, p] of PLATFORM_HOSTS) if (host === s || host.endsWith('.' + s)) return p;
  return undefined;
}
export function matchImage(image: string): Target | undefined {
  const repo = image.split('@')[0].split(':')[0].toLowerCase();
  for (const [re, t] of IMAGES) if (re.test(repo)) return t;
  return undefined;
}

const PRETTY: Record<string, string> = {
  express: 'Express', fastify: 'Fastify', koa: 'Koa', hono: 'Hono', '@hono/node-server': 'Hono', '@nestjs/core': 'NestJS',
  '@trpc/server': 'tRPC', 'apollo-server': 'Apollo GraphQL', '@apollo/server': 'Apollo GraphQL', 'graphql-yoga': 'GraphQL Yoga',
  restify: 'Restify', '@hapi/hapi': 'hapi', elysia: 'Elysia', 'socket.io': 'Socket.IO', ws: 'WebSocket server', h3: 'h3', nitropack: 'Nitro',
  flask: 'Flask', fastapi: 'FastAPI', django: 'Django', uvicorn: 'ASGI (uvicorn)', gunicorn: 'WSGI (gunicorn)', starlette: 'Starlette',
  aiohttp: 'aiohttp', sanic: 'Sanic', litestar: 'Litestar', axum: 'Axum', 'actix-web': 'Actix Web', rocket: 'Rocket', warp: 'warp',
  poem: 'Poem', tide: 'Tide', tonic: 'gRPC (tonic)', 'github.com/gin-gonic/gin': 'Gin', 'github.com/gorilla/mux': 'gorilla/mux',
  'google.golang.org/grpc': 'gRPC (Go)', grpcio: 'gRPC (Python)', '@grpc/grpc-js': 'gRPC (Node)', celery: 'Celery', dramatiq: 'Dramatiq',
  arq: 'arq', rq: 'RQ', 'node-cron': 'node-cron', agenda: 'Agenda', 'graphile-worker': 'Graphile Worker', temporalio: 'Temporal',
  '@temporalio/worker': 'Temporal', 'react-dom': 'React', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular', astro: 'Astro',
  'hex:phoenix': 'Phoenix', 'hex:plug_cowboy': 'Plug', 'hex:bandit': 'Bandit', 'hex:broadway': 'Broadway',
  'com.typesafe.akka:akka-http': 'Akka HTTP', 'org.apache.pekko:pekko-http': 'Pekko HTTP', 'org.http4s:http4s-ember-server': 'http4s',
  'org.http4s:http4s-blaze-server': 'http4s', 'org.http4s:http4s-netty-server': 'http4s', 'dev.zio:zio-http': 'ZIO HTTP', 'play:framework': 'Play',
  'com.twitter:finatra-http-server': 'Finatra', 'com.lihaoyi:cask': 'Cask', 'ring:ring': 'Ring', 'ring:ring-jetty-adapter': 'Ring',
  'info.sunng:ring-jetty9-adapter': 'Ring', 'http-kit:http-kit': 'http-kit', 'aleph:aleph': 'Aleph', 'io.pedestal:pedestal.service': 'Pedestal',
  'pub:shelf': 'Shelf (Dart)', 'pub:dart_frog': 'Dart Frog', 'pub:serverpod': 'Serverpod', 'cpp:drogon': 'Drogon', 'cpp:crow': 'Crow',
  'cpp:pistache': 'Pistache', 'cpp:cpp-httplib': 'cpp-httplib', 'cpp:httplib': 'cpp-httplib', 'cpp:oatpp': 'Oat++', 'cpp:restbed': 'Restbed',
  'cpp:cpprestsdk': 'C++ REST SDK', 'cpp:grpc': 'gRPC (C++)', 'cpp:userver': 'userver',
  rails: 'Ruby on Rails', sinatra: 'Sinatra', hanami: 'Hanami', roda: 'Roda', grape: 'Grape', 'laravel/framework': 'Laravel',
  'symfony/framework-bundle': 'Symfony', 'slim/slim': 'Slim', 'sdk:web': 'ASP.NET Core', 'sdk:worker': '.NET Worker', sidekiq: 'Sidekiq', resque: 'Resque',
  nuxt: 'Nuxt', '@sveltejs/kit': 'SvelteKit', 'solid-js': 'Solid', preact: 'Preact',
};
export function prettyTech(dep?: string): string | undefined {
  if (!dep) return dep;
  if (PRETTY[dep]) return PRETTY[dep];
  if (dep.startsWith('github.com/labstack/echo')) return 'Echo';
  if (dep.startsWith('github.com/gofiber/fiber')) return 'Fiber';
  if (dep.startsWith('github.com/go-chi/chi')) return 'chi';
  if (dep.startsWith('org.springframework.boot:')) return 'Spring Boot';
  if (dep.startsWith('io.ktor:')) return 'Ktor';
  if (dep.startsWith('com.softwaremill.sttp.tapir:')) return 'Tapir';
  if (dep.startsWith('io.micronaut:')) return 'Micronaut';
  if (dep.startsWith('io.quarkus:')) return 'Quarkus';
  if (dep === 'io.javalin:javalin') return 'Javalin';
  if (dep === 'io.vertx:vertx-web') return 'Vert.x';
  return dep;
}
