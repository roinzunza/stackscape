// Infrastructure as code: Terraform, CloudFormation / SAM, AWS CDK and Pulumi, all mapped through one resource table.
import path from 'node:path';
import YAML from 'yaml';
import type { Evidence, NodeKind } from '../../shared/graph.ts';
import { norm, STRENGTH, slug } from '../builder.ts';
import { platformOfHost } from '../catalog.ts';
import type { Ctx, Unit } from '../units.ts';

// Every tool is translated to Terraform resource type names, so this is the one table of what a resource is.
const TF: [RegExp, NodeKind, string][] = [
  [/^aws_(db_instance|rds_cluster)$/, 'database', 'RDS'], [/^aws_dynamodb_table$/, 'database', 'DynamoDB'],
  [/^aws_docdb_cluster$/, 'database', 'DocumentDB'], [/^aws_neptune_cluster$/, 'database', 'Neptune'],
  [/^aws_elasticache_(cluster|replication_group|serverless_cache)$/, 'cache', 'ElastiCache'], [/^aws_memorydb_cluster$/, 'cache', 'MemoryDB'],
  [/^aws_s3_bucket$/, 'storage', 'S3'], [/^aws_efs_file_system$/, 'storage', 'EFS'],
  [/^aws_sqs_queue$/, 'queue', 'SQS'], [/^aws_sns_topic$/, 'queue', 'SNS'], [/^aws_kinesis_stream$/, 'queue', 'Kinesis'],
  [/^aws_msk_cluster$/, 'queue', 'MSK (Kafka)'], [/^aws_mq_broker$/, 'queue', 'Amazon MQ'], [/^aws_cloudwatch_event_bus$/, 'queue', 'EventBridge'],
  [/^aws_lambda_function$/, 'function', 'Lambda'], [/^aws_ecs_service$/, 'service', 'ECS'], [/^aws_instance$/, 'service', 'EC2'],
  [/^aws_apprunner_service$/, 'service', 'App Runner'], [/^aws_elastic_beanstalk_environment$/, 'service', 'Elastic Beanstalk'],
  [/^aws_sfn_state_machine$/, 'worker', 'Step Functions'], [/^aws_(lb|alb|elb)$/, 'edge', 'Load balancer'],
  [/^aws_(api_gateway_rest_api|apigatewayv2_api)$/, 'edge', 'API Gateway'], [/^aws_appsync_graphql_api$/, 'edge', 'AppSync'],
  [/^aws_cloudfront_distribution$/, 'edge', 'CloudFront'], [/^aws_route53_record$/, 'edge', 'Route 53'], [/^aws_opensearch_domain$/, 'database', 'OpenSearch'],
  [/^aws_cognito_user_pool$/, 'external', 'Cognito'],
  [/^google_sql_database_instance$/, 'database', 'Cloud SQL'], [/^google_redis_instance$/, 'cache', 'Memorystore'],
  [/^google_storage_bucket$/, 'storage', 'Cloud Storage'], [/^google_pubsub_topic$/, 'queue', 'Pub/Sub'],
  [/^google_firestore_database$/, 'database', 'Firestore'], [/^google_spanner_instance$/, 'database', 'Spanner'],
  [/^google_cloud_run_(v2_)?service$/, 'service', 'Cloud Run'], [/^google_cloudfunctions2?_function$/, 'function', 'Cloud Functions'],
  [/^google_compute_instance$/, 'service', 'Compute Engine'], [/^google_dns_record_set$/, 'edge', 'Cloud DNS'],
  [/^azurerm_(postgresql|mysql|mssql)_.*server$/, 'database', 'Azure SQL'], [/^azurerm_cosmosdb_account$/, 'database', 'Cosmos DB'],
  [/^azurerm_redis_cache$/, 'cache', 'Azure Cache'], [/^azurerm_storage_account$/, 'storage', 'Azure Storage'],
  [/^azurerm_servicebus_(queue|topic)$/, 'queue', 'Service Bus'], [/^azurerm_eventhub$/, 'queue', 'Event Hubs'],
  [/^azurerm_(linux_|windows_)?web_app$/, 'service', 'App Service'], [/^azurerm_container_app$/, 'service', 'Container Apps'],
  [/^azurerm_(linux_|windows_)?function_app$/, 'function', 'Azure Functions'],
  [/^cloudflare_(record|dns_record)$/, 'edge', 'Cloudflare DNS'], [/^cloudflare_workers?_script$/, 'function', 'Cloudflare Worker'],
  [/^cloudflare_r2_bucket$/, 'storage', 'R2'], [/^cloudflare_workers_kv_namespace$/, 'storage', 'Workers KV'],
  [/^cloudflare_d1_database$/, 'database', 'D1'], [/^cloudflare_queue$/, 'queue', 'Cloudflare Queues'],
  [/^cloudflare_load_balancer$/, 'edge', 'Cloudflare LB'],
  [/^digitalocean_database_cluster$/, 'database', 'DO Managed DB'], [/^digitalocean_app$/, 'service', 'DO App Platform'],
  [/^heroku_app$/, 'service', 'Heroku'], [/^railway_service$/, 'service', 'Railway'], [/^fly_app$/, 'service', 'Fly.io'],
  [/^vercel_project$/, 'service', 'Vercel'], [/^kubernetes_deployment(_v1)?$/, 'service', 'Kubernetes'],
  [/^mongodbatlas_(cluster|advanced_cluster)$/, 'database', 'MongoDB Atlas'], [/^upstash_redis_database$/, 'cache', 'Upstash'],
  [/^neon_project$/, 'database', 'Neon'],
];
const PROVIDER: Record<string, string> = { aws: 'AWS', google: 'GCP', azurerm: 'Azure', cloudflare: 'Cloudflare', digitalocean: 'DigitalOcean',
  heroku: 'Heroku', railway: 'Railway', fly: 'Fly.io', vercel: 'Vercel', kubernetes: 'Kubernetes', mongodbatlas: 'MongoDB Atlas', upstash: 'Upstash', neon: 'Neon' };

/** Registry modules that wrap one of the resources above. */
const TF_MODULES: [RegExp, string][] = [
  [/terraform-aws-modules\/rds(-aurora)?\/aws/, 'aws_db_instance'], [/terraform-aws-modules\/elasticache\/aws/, 'aws_elasticache_cluster'],
  [/terraform-aws-modules\/s3-bucket\/aws/, 'aws_s3_bucket'], [/terraform-aws-modules\/sqs\/aws/, 'aws_sqs_queue'],
  [/terraform-aws-modules\/sns\/aws/, 'aws_sns_topic'], [/terraform-aws-modules\/dynamodb-table\/aws/, 'aws_dynamodb_table'],
  [/terraform-aws-modules\/lambda\/aws/, 'aws_lambda_function'], [/terraform-aws-modules\/ecs\/aws\/\/modules\/service/, 'aws_ecs_service'],
  [/terraform-aws-modules\/alb\/aws/, 'aws_lb'], [/terraform-aws-modules\/apigateway-v2\/aws/, 'aws_apigatewayv2_api'],
  [/terraform-aws-modules\/cloudfront\/aws/, 'aws_cloudfront_distribution'], [/terraform-aws-modules\/msk-kafka-cluster\/aws/, 'aws_msk_cluster'],
  [/terraform-aws-modules\/opensearch\/aws/, 'aws_opensearch_domain'], [/terraform-aws-modules\/step-functions\/aws/, 'aws_sfn_state_machine'],
  [/terraform-aws-modules\/appsync\/aws/, 'aws_appsync_graphql_api'], [/terraform-aws-modules\/eventbridge\/aws/, 'aws_cloudwatch_event_bus'],
  [/terraform-google-modules\/sql-db\/google/, 'google_sql_database_instance'], [/terraform-google-modules\/memorystore\/google/, 'google_redis_instance'],
  [/terraform-google-modules\/cloud-storage\/google/, 'google_storage_bucket'], [/terraform-google-modules\/pubsub\/google/, 'google_pubsub_topic'],
  [/GoogleCloudPlatform\/cloud-run\/google/, 'google_cloud_run_v2_service'],
];

const CFN: [RegExp, string][] = [
  [/^AWS::RDS::DB(Instance|Cluster)$/, 'aws_db_instance'], [/^AWS::(DynamoDB::(Global)?Table|Serverless::SimpleTable)$/, 'aws_dynamodb_table'],
  [/^AWS::ElastiCache::(CacheCluster|ReplicationGroup|ServerlessCache)$/, 'aws_elasticache_cluster'], [/^AWS::S3::Bucket$/, 'aws_s3_bucket'],
  [/^AWS::SQS::Queue$/, 'aws_sqs_queue'], [/^AWS::SNS::Topic$/, 'aws_sns_topic'], [/^AWS::Kinesis::Stream$/, 'aws_kinesis_stream'],
  [/^AWS::MSK::Cluster$/, 'aws_msk_cluster'], [/^AWS::(Lambda::Function|Serverless::Function)$/, 'aws_lambda_function'],
  [/^AWS::ECS::Service$/, 'aws_ecs_service'], [/^AWS::EC2::Instance$/, 'aws_instance'], [/^AWS::AppRunner::Service$/, 'aws_apprunner_service'],
  [/^AWS::ElasticLoadBalancingV2::LoadBalancer$/, 'aws_lb'], [/^AWS::(ApiGateway::RestApi|ApiGatewayV2::Api|Serverless::(Http)?Api)$/, 'aws_api_gateway_rest_api'],
  [/^AWS::CloudFront::Distribution$/, 'aws_cloudfront_distribution'], [/^AWS::Route53::RecordSet$/, 'aws_route53_record'],
  [/^AWS::OpenSearchService::Domain$/, 'aws_opensearch_domain'], [/^AWS::(StepFunctions::StateMachine|Serverless::StateMachine)$/, 'aws_sfn_state_machine'],
  [/^AWS::Events::EventBus$/, 'aws_cloudwatch_event_bus'], [/^AWS::Cognito::UserPool$/, 'aws_cognito_user_pool'], [/^AWS::AppSync::GraphQLApi$/, 'aws_appsync_graphql_api'],
];

/** CDK construct class (optionally with its module, e.g. "dynamodb.Table"). */
const CDK: [RegExp, string][] = [
  [/^(rds\.)?(DatabaseInstance|DatabaseInstanceFromSnapshot|DatabaseCluster|ServerlessCluster|ServerlessClusterFromSnapshot)$/, 'aws_db_instance'],
  [/^(dynamodb\.)?(Table|TableV2)$/, 'aws_dynamodb_table'], [/^(s3\.)?Bucket$/, 'aws_s3_bucket'], [/^(sqs\.)?Queue$/, 'aws_sqs_queue'],
  [/^(sns\.)?Topic$/, 'aws_sns_topic'], [/^kinesis\.Stream$/, 'aws_kinesis_stream'], [/^(elasticache\.)?Cfn(CacheCluster|ReplicationGroup|ServerlessCache)$/, 'aws_elasticache_cluster'],
  [/^((lambda|lambda_nodejs|lambda_python|lambda_go|lambdaNodejs|nodejs|python|go)\.)?(Function|NodejsFunction|PythonFunction|GoFunction|DockerImageFunction|SingletonFunction)$/, 'aws_lambda_function'],
  [/^((ecs|ecs_patterns|ecsPatterns)\.)?(FargateService|Ec2Service|ApplicationLoadBalancedFargateService|ApplicationLoadBalancedEc2Service|NetworkLoadBalancedFargateService|QueueProcessingFargateService)$/, 'aws_ecs_service'],
  [/^ec2\.Instance$/, 'aws_instance'], [/^apprunner\.Service$/, 'aws_apprunner_service'],
  [/^((apigateway|apigw|apigatewayv2|apigwv2)\.)?(RestApi|LambdaRestApi|SpecRestApi|HttpApi|WebSocketApi)$/, 'aws_api_gateway_rest_api'],
  [/^(cloudfront\.)?(Distribution|CloudFrontWebDistribution)$/, 'aws_cloudfront_distribution'], [/^(route53\.)?(ARecord|AaaaRecord|CnameRecord)$/, 'aws_route53_record'],
  [/^(opensearch|es)\.Domain$/, 'aws_opensearch_domain'], [/^((elbv2|elasticloadbalancingv2)\.)?(ApplicationLoadBalancer|NetworkLoadBalancer)$/, 'aws_lb'],
  [/^msk\.(Cluster|CfnCluster)$/, 'aws_msk_cluster'], [/^((sfn|stepfunctions)\.)?StateMachine$/, 'aws_sfn_state_machine'],
  [/^(cognito\.)?UserPool$/, 'aws_cognito_user_pool'], [/^(events\.)?EventBus$/, 'aws_cloudwatch_event_bus'],
];

/** Pulumi "provider.module.Class" tokens whose Terraform name isn't the mechanical one. */
const PULUMI_EXCEPTIONS: Record<string, string> = {
  'aws.rds.Instance': 'aws_db_instance', 'aws.ec2.Instance': 'aws_instance', 'aws.lb.LoadBalancer': 'aws_lb', 'aws.alb.LoadBalancer': 'aws_lb',
  'aws.apigateway.RestApi': 'aws_api_gateway_rest_api', 'aws.s3.BucketV2': 'aws_s3_bucket', 'aws.lambda.CallbackFunction': 'aws_lambda_function',
  'aws.sfn.StateMachine': 'aws_sfn_state_machine', 'awsx.ecs.FargateService': 'aws_ecs_service', 'awsx.ecs.EC2Service': 'aws_ecs_service',
  'awsx.lb.ApplicationLoadBalancer': 'aws_lb', 'awsx.classic.ecs.FargateService': 'aws_ecs_service', 'awsx.classic.ecs.EC2Service': 'aws_ecs_service',
  'gcp.cloudrun.Service': 'google_cloud_run_service', 'gcp.cloudrunv2.Service': 'google_cloud_run_v2_service',
  'gcp.cloudfunctions.Function': 'google_cloudfunctions_function', 'gcp.cloudfunctionsv2.Function': 'google_cloudfunctions2_function',
  'k8s.apps.v1.Deployment': 'kubernetes_deployment', 'kubernetes.apps.v1.Deployment': 'kubernetes_deployment',
};
const PULUMI_PROVIDER: Record<string, string> = { aws: 'aws', gcp: 'google', azure: 'azurerm', cloudflare: 'cloudflare', digitalocean: 'digitalocean' };
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
function pulumiType(token: string) {
  if (PULUMI_EXCEPTIONS[token]) return PULUMI_EXCEPTIONS[token];
  const [p, ...rest] = token.split('.');
  return PULUMI_PROVIDER[p] ? [PULUMI_PROVIDER[p], ...rest.map(snake)].join('_') : undefined;
}

const ENGINE: [RegExp, string][] = [[/postgres/i, 'PostgreSQL'], [/sqlserver|mssql/i, 'SQL Server'], [/mysql|mariadb|aurora(?!.*postgres)/i, 'MySQL'], [/valkey|redis/i, 'Redis'], [/memcached/i, 'Memcached']];
/** The engine behind a managed database or cache, from its config text (`engine = "postgres"`, `DatabaseInstanceEngine.postgres(...)`). */
function engineOf(kind: NodeKind, body: string) {
  if (kind !== 'database' && kind !== 'cache') return undefined;
  const hint = body.match(/(?:engine|Engine|database_version|databaseVersion|DatabaseVersion|EngineVersion)[^\n]{0,80}/g)?.join(' ') ?? '';
  return ENGINE.find(([re]) => re.test(hint))?.[1];
}

interface Resource { key: string; type: string; label: string; body: string; ev: Evidence; codePaths: string[]; base: string; tool: string }

/** Add the resources a tool found, link them through their references, and to the code they deploy. */
function emit(ctx: Ctx, res: Resource[], refsOf: (r: Resource) => string[]) {
  const { b } = ctx;
  const ids = new Map<string, string>();
  const claims: { id: string; kind: NodeKind; u: Unit }[] = [];
  for (const r of res) {
    const hit = TF.find(([re]) => re.test(r.type)); if (!hit) continue;
    const [, kind, tech] = hit;
    const platform = PROVIDER[r.type.split('_')[0]] ?? r.type.split('_')[0];
    const engine = engineOf(kind, r.body);
    const id = kind === 'edge' && r.label.includes('.') ? 'edge:' + r.label.toLowerCase() : `${r.tool}:${r.key}`;
    const g = b.group({ id: slug(platform), label: platform, platform });
    b.node({ id, label: r.label, kind, tech: engine ? `${tech} (${engine})` : tech, platform, group: g, confidence: .95, evidence: r.ev,
      meta: { [r.tool]: r.key, ...(engine ? { engine } : {}) } }, STRENGTH.config);
    ids.set(r.key, id);
    if (kind === 'function' || kind === 'service' || kind === 'worker') { const u = codeUnit(ctx, r); if (u) claims.push({ id, kind, u }); }
  }
  // several deployments of one folder (handlers, ECS services sharing an image) stay separate and stand in for it
  for (const c of claims) {
    if (claims.filter(o => o.u === c.u).length > 1) {
      c.u.role = 'library';
      const n = b.get(c.id); if (n) { n.dir = c.u.dir || '.'; n.meta = { ...n.meta, language: c.u.language }; }
      continue;
    }
    if (c.u.role === 'library') c.u.role = c.kind === 'function' ? 'function' : c.kind === 'worker' ? 'worker' : 'service';
    b.alias(c.id, c.u.id);
  }
  for (const r of res) {
    const from = ids.get(r.key); if (!from) continue;
    for (const to of new Set(refsOf(r).map(k => ids.get(k)).filter((x): x is string => !!x && x !== from))) {
      const k = b.get(to)?.kind;
      // an API or load balancer routes to what it references; everything else uses it
      const [a, z] = b.get(from)?.kind !== 'edge' && k === 'edge' ? [to, from] : [from, to];
      b.edge({ from: a, to: z, kind: dataish(b.get(z)?.kind), confidence: .85, evidence: r.ev });
    }
  }
  return ids;
}
const dataish = (k?: NodeKind) => (k === 'database' || k === 'cache' || k === 'storage' ? 'data' : k === 'queue' ? 'async' : 'sync');

/** The code unit a function or service resource deploys, if its code lives in this repo. */
function codeUnit(ctx: Ctx, r: Resource): Unit | undefined {
  const project = r.base;
  const units = ctx.units.filter(u => !(u.dir === '' ? true : project === u.dir || project.startsWith(u.dir + '/')));
  const owner = (p: string) => units.filter(u => p === u.dir || p.startsWith(u.dir + '/')).sort((a, z) => z.dir.length - a.dir.length)[0];
  let unit: Unit | undefined;
  for (const raw of r.codePaths) {
    const clean = raw.replace(/\$\{path\.(module|root)\}\/?/g, '').replace(/^\.\//, '');
    for (const baseDir of [path.posix.dirname(r.ev.file), project, '']) {
      const p = path.posix.normalize(path.posix.join(baseDir, clean)).replace(/^\.\/?|\/$/g, '');
      if (!p.startsWith('..') && (unit = owner(p))) break;
    }
    if (unit) break;
  }
  // otherwise a deployed name that matches a unit (an ECS service "api" running the api folder's image)
  if (!unit) {
    const label = norm(r.label.replace(/[-_](prod|production|staging|stage|dev|service|svc)$/i, ''));
    const same = units.filter(u => norm(u.name) === label && u.role !== 'mobile' && u.role !== 'web');
    if (same.length === 1) unit = same[0];
  }
  return unit;
}

// ---------------- Terraform

function hclBlocks(lines: string[], file: string) {
  const out: { kind: 'resource' | 'module' | 'data'; type: string; name: string; body: string; line: number; snippet: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(resource|data)\s+"([\w-]+)"\s+"([\w-]+)"\s*\{/) ?? lines[i].match(/^\s*(module)\s+"([\w-]+)"\s*\{/);
    if (!m) continue;
    let depth = 0, j = i; const body: string[] = [];
    for (; j < lines.length; j++) {
      const l = lines[j].replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/#.*$|\/\/.*$/, '');
      depth += (l.match(/\{/g) ?? []).length - (l.match(/\}/g) ?? []).length;
      body.push(lines[j]);
      if (depth <= 0 && (j > i || l.includes('}'))) break;
    }
    const [kind, type, name] = m[1] === 'module' ? ['module', 'module', m[2]] : [m[1], m[2], m[3]];
    out.push({ kind: kind as 'resource', type, name, body: body.join('\n'), line: i + 1, snippet: lines[i] });
    i = j;
  }
  return out.map(x => ({ ...x, file }));
}
/** A top-level string attribute of a block (not one inside a nested block). */
function attr(body: string, key: string) {
  let depth = 0;
  for (const l of body.split('\n')) {
    const m = depth === 1 ? l.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`)) : null;
    if (m) return m[1];
    const s = l.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    depth += (s.match(/\{/g) ?? []).length - (s.match(/\}/g) ?? []).length;
  }
  return undefined;
}
/** `${random_pet.this.id}-lambda-get` -> `lambda-get`. */
const tidy = (label: string | undefined) => label?.replace(/\$\{[^}]*\}/g, '').replace(/^[-_.]+|[-_.]+$/g, '') || undefined;

export async function terraform(ctx: Ctx) {
  const { fs } = ctx;
  const blocks: ReturnType<typeof hclBlocks> = [];
  for (const f of fs.files.filter(f => f.endsWith('.tf'))) blocks.push(...hclBlocks(await fs.lines(f), f));
  if (!blocks.length) return;
  const zones = new Map<string, string>();
  for (const r of blocks) if (r.type === 'cloudflare_zone') { const z = attr(r.body, 'zone') ?? attr(r.body, 'name'); if (z) { zones.set(r.name, z); ctx.ownDomains.add(z); } }
  for (const r of blocks) if (r.type === 'aws_route53_zone' || r.type === 'google_dns_managed_zone') { const z = attr(r.body, 'name') ?? attr(r.body, 'dns_name'); if (z) ctx.ownDomains.add(z.replace(/\.$/, '')); }

  // Terraform names are scoped to a folder (one module)
  const dirOf = (f: string) => path.posix.dirname(f);
  const keyOf = (r: typeof blocks[number]) => `${dirOf(r.file)}:` + (r.kind === 'module' ? `module.${r.name}` : r.kind === 'data' ? `data.${r.type}.${r.name}` : `${r.type}.${r.name}`);
  const byKey = new Map(blocks.map(r => [keyOf(r), r]));
  const direct = (body: string, file: string) => [...body.matchAll(/\b(module\.[\w-]+|data\.[a-z][a-z0-9_]*\.[\w-]+|[a-z][a-z0-9_]*\.[\w-]+)/g)].map(m => `${dirOf(file)}:${m[1]}`).filter(k => byKey.has(k));
  const res: Resource[] = [];
  for (const r of blocks) {
    const type = r.kind === 'module' ? TF_MODULES.find(([re]) => re.test(attr(r.body, 'source') ?? ''))?.[1] : r.kind === 'resource' ? r.type : undefined;
    if (!type) continue;
    let label = ['name', 'function_name', 'bucket', 'identifier', 'cluster_name', 'table_name'].map(k => tidy(attr(r.body, k))).find(Boolean) ?? r.name;
    if (type.startsWith('cloudflare_') && TF.find(([re]) => re.test(type))?.[1] === 'edge') {
      const zref = r.body.match(/zone_id\s*=\s*cloudflare_zone\.([\w-]+)/)?.[1];
      const zone = zref ? zones.get(zref) : zones.size === 1 ? [...zones.values()][0] : undefined;
      label = zone ? (label === '@' ? zone : `${label}.${zone}`) : label;
      if (label.includes('.')) ctx.ownDomains.add(label);
    }
    // code paths, also through helpers like data "archive_file"
    const via = direct(r.body, r.file).map(k => byKey.get(k)!.body).join('\n');
    const codePaths = [...`${r.body}\n${via}`.matchAll(/^\s*(?:source_dir|source_file|source_path|filename|working_dir)\s*=\s*"([^"]+)"/gm)].map(m => m[1]);
    const ev: Evidence = { file: r.file, line: r.line, snippet: r.snippet, extractor: 'terraform' };
    res.push({ key: keyOf(r), type, label, body: r.body, ev, codePaths, base: path.posix.dirname(r.file), tool: 'tf' });
    const content = attr(r.body, 'content') ?? attr(r.body, 'value') ?? attr(r.body, 'records');
    if (content && TF.find(([re]) => re.test(type))?.[1] === 'edge') {
      const plat = platformOfHost(content.toLowerCase());
      if (plat) ctx.pendingLinks.push({ from: label.includes('.') ? 'edge:' + label.toLowerCase() : `tf:${keyOf(r)}`, platform: plat, hostHint: label, ev });
    }
  }
  // references pass through resources that aren't on the map (task definitions, IAM policies, permissions)
  const resKeys = new Set(res.filter(r => TF.some(([re]) => re.test(r.type))).map(r => r.key));
  const refsOf = (r: Resource) => {
    const out = new Set<string>(), seen = new Set([r.key]);
    const walk = (body: string, depth: number) => {
      for (const k of direct(body, r.ev.file)) {
        if (seen.has(k)) continue; seen.add(k);
        if (resKeys.has(k)) out.add(k); else if (depth < 2) walk(byKey.get(k)!.body, depth + 1);
      }
    };
    walk(r.body, 0);
    return [...out];
  };
  const ids = emit(ctx, res, refsOf);
  // a load balancer reaches the services registered in a target group its listener forwards to
  for (const l of blocks.filter(r => /^aws_a?lb_listener(_rule)?$/.test(r.type))) {
    const refs = direct(l.body, l.file);
    const lb = refs.map(k => ids.get(k)).find(id => id && ctx.b.get(id)?.kind === 'edge');
    for (const tg of refs.filter(k => /aws_a?lb_target_group\./.test(k)))
      for (const r of res) if (r.key !== tg && direct(r.body, r.ev.file).includes(tg) && ids.get(r.key) && lb)
        ctx.b.edge({ from: lb, to: ids.get(r.key)!, kind: 'sync', protocol: 'https', confidence: .85, evidence: { file: l.file, line: l.line, snippet: l.snippet, extractor: 'terraform' } });
  }
  // event source mappings and subscriptions: the queue or stream calls the function
  for (const r of blocks.filter(r => /^aws_(lambda_event_source_mapping|sns_topic_subscription|cloudwatch_event_target)$/.test(r.type))) {
    const refs = direct(r.body, r.file).map(k => ids.get(k)).filter((x): x is string => !!x);
    const src = refs.find(id => ['queue', 'database'].includes(ctx.b.get(id)?.kind ?? '')), fn = refs.find(id => ['function', 'service', 'worker'].includes(ctx.b.get(id)?.kind ?? ''));
    if (src && fn) ctx.b.edge({ from: src, to: fn, kind: 'async', protocol: 'event source', confidence: .9, evidence: { file: r.file, line: r.line, snippet: r.snippet, extractor: 'terraform' } });
  }
}

// ---------------- CloudFormation / SAM

const CFN_TAGS = ['Ref', 'Sub', 'GetAtt', 'Join', 'Select', 'Split', 'If', 'Equals', 'Not', 'And', 'Or', 'FindInMap', 'ImportValue', 'GetAZs', 'Base64', 'Condition', 'Cidr', 'Transform']
  .flatMap(t => {
    const key = t === 'Ref' || t === 'Condition' ? t : 'Fn::' + t;
    const resolve = (v: unknown) => ({ [key]: (v as any)?.toJSON?.() ?? v });
    return [{ tag: '!' + t, resolve }, { tag: '!' + t, collection: 'seq' as const, resolve }, { tag: '!' + t, collection: 'map' as const, resolve }];
  });

export async function cloudformation(ctx: Ctx) {
  const { fs, b } = ctx;
  for (const f of fs.files.filter(f => /\.(ya?ml|json|template)$/.test(f))) {
    const text = await fs.text(f);
    if (!/AWSTemplateFormatVersion|AWS::Serverless-2016-10-31|"?Type"?\s*:\s*"?AWS::/.test(text)) continue;
    let doc: any; try { doc = f.endsWith('.json') ? JSON.parse(text) : YAML.parse(text, { customTags: CFN_TAGS as any, logLevel: 'silent' }); } catch { continue; }
    const resources: Record<string, any> = doc?.Resources; if (!resources || typeof resources !== 'object') continue;
    const lines = await fs.lines(f);
    const evFor = (name: string): Evidence => { const i = lines.findIndex(l => new RegExp(`^\\s*"?${name}"?\\s*:`).test(l)); return { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? lines[i] : undefined, extractor: 'cloudformation' }; };
    const refsIn = (v: unknown): string[] => {
      const out: string[] = [];
      const walk = (x: any) => {
        if (typeof x === 'string') { for (const m of x.matchAll(/\$\{([\w]+)(?:\.[\w.]+)?\}/g)) out.push(m[1]); return; }
        if (!x || typeof x !== 'object') return;
        if (Array.isArray(x)) { x.forEach(walk); return; }
        if (typeof x.Ref === 'string') out.push(x.Ref);
        const ga = x['Fn::GetAtt']; if (ga) out.push(Array.isArray(ga) ? ga[0] : String(ga).split('.')[0]);
        Object.values(x).forEach(walk);
      };
      walk(v);
      return out.filter(n => n in resources);
    };
    const base = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
    const res: Resource[] = [];
    const implicitApi = Object.values(resources).some((r: any) => Object.values<any>(r?.Properties?.Events ?? {}).some(e => /^(Api|HttpApi)$/.test(e?.Type) && !e?.Properties?.RestApiId && !e?.Properties?.ApiId));
    for (const [name, r] of Object.entries<any>(resources)) {
      const type = CFN.find(([re]) => re.test(String(r?.Type)))?.[1]; if (!type) continue;
      const p = r.Properties ?? {};
      const label = [p.FunctionName, p.TableName, p.BucketName, p.QueueName, p.TopicName, p.DBInstanceIdentifier, p.Name].find(x => typeof x === 'string') ?? name;
      const codePaths = [p.CodeUri, p.Code?.S3Key ? undefined : p.Code, p.ContentUri].filter((x): x is string => typeof x === 'string');
      res.push({ key: name, type, label, body: JSON.stringify(p), ev: evFor(name), codePaths, base, tool: 'cfn' });
    }
    if (implicitApi) res.push({ key: 'ServerlessApi', type: 'aws_api_gateway_rest_api', label: 'API Gateway', body: '', ev: { file: f, extractor: 'cloudformation' }, codePaths: [], base, tool: 'cfn' });
    const ids = emit(ctx, res.map(r => ({ ...r, key: `${f}#${r.key}` })), r => refsIn(resources[r.key.split('#')[1]]?.Properties).map(n => `${f}#${n}`));
    // SAM events: what triggers each function
    for (const [name, r] of Object.entries<any>(resources)) {
      const fn = ids.get(`${f}#${name}`); if (!fn) continue;
      for (const e of Object.values<any>(r?.Properties?.Events ?? {})) {
        const ev = evFor(name);
        if (/^(Api|HttpApi)$/.test(e?.Type)) {
          const api = ids.get(`${f}#${refsIn(e.Properties?.RestApiId ?? e.Properties?.ApiId)[0] ?? 'ServerlessApi'}`);
          if (api) b.edge({ from: api, to: fn, kind: 'sync', protocol: 'https', label: e.Properties?.Path ? `${e.Properties.Method ?? ''} ${e.Properties.Path}`.trim() : undefined, confidence: .9, evidence: ev });
        } else {
          const src = refsIn(e?.Properties).map(n => ids.get(`${f}#${n}`)).find(Boolean);
          if (src) b.edge({ from: src, to: fn, kind: 'async', protocol: 'event source', confidence: .9, evidence: ev });
        }
      }
    }
  }
}

// ---------------- AWS CDK and Pulumi (code)

interface Construct { v?: string; type: string; label: string; start: number; end: number; file: string; line: number; snippet: string }

/** Constructs created in code: `const table = new dynamodb.Table(this, 'Orders', ...)`, `db = aws.rds.Instance("db", ...)`. */
function constructs(lines: string[], file: string, match: (l: string) => { v?: string; type?: string; label: string } | undefined): Construct[] {
  const out: Construct[] = [];
  for (const [i, l] of lines.entries()) {
    const m = match(l); if (!m?.type) continue;
    out.push({ v: m.v, type: m.type, label: m.label, start: i, end: lines.length, file, line: i + 1, snippet: l });
  }
  for (const c of out) {
    let depth = 0;
    for (let j = c.start; j < Math.min(lines.length, c.start + 150); j++) {
      const l = lines[j].replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
      depth += (l.match(/\(/g) ?? []).length - (l.match(/\)/g) ?? []).length;
      if (depth <= 0) { c.end = j + 1; break; }
    }
  }
  return out;
}

async function codeIac(ctx: Ctx, tool: 'cdk' | 'pulumi', roots: string[], match: (l: string, file: string) => { v?: string; type?: string; label: string } | undefined) {
  const { fs, b } = ctx;
  for (const root of roots) {
    const files = fs.under(root).filter(f => /\.(ts|js|py|go|java|cs)$/.test(f) && !/(^|\/)(node_modules|cdk\.out|test|tests|__tests__)\//.test(f.slice(root ? root.length + 1 : 0)));
    const all: (Construct & { text: string })[] = [];
    const plain = new Map<string, string>();   // const hosts = pulumi.all([db.endpoint, ...]): references pass through
    for (const f of files) {
      const lines = await fs.lines(f);
      const found = constructs(lines, f, l => match(l, f));
      all.push(...found.map(c => ({ ...c, text: lines.slice(c.start, c.end).join('\n') })));
      for (const [i, l] of lines.entries()) { const m = l.match(/^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(.*)$/); if (m && !found.some(c => c.start === i)) plain.set(m[1], [m[2], ...lines.slice(i + 1, i + 6)].join('\n')); }
    }
    if (!all.length) continue;
    const byVar = new Map(all.filter(c => c.v).map(c => [c.v!, c]));
    const keyOf = (c: Construct) => `${c.file}:${c.line}`;
    const res: Resource[] = all.map(c => ({
      key: keyOf(c), type: c.type, label: c.label, body: c.text, base: root, tool,
      ev: { file: c.file, line: c.line, snippet: c.snippet, extractor: tool },
      codePaths: [...c.text.matchAll(/(?:fromAsset|fromImageAsset|fromDockerBuild|FileArchive|AssetArchive|entry|codeUri|path|context)\s*[:(=]\s*(?:path\.(?:join|resolve)\(\s*__dirname\s*,\s*)?['"]([^'"]+)['"]/g)].map(m => m[1]),
    }));
    const varsIn = (text: string) => [...text.matchAll(/\b([A-Za-z_]\w*)\b/g)].map(m => m[1]);
    const refsOf = (r: Resource) => {
      const found = new Set<string>(), seen = new Set<string>();
      const walk = (text: string, depth: number) => {
        for (const v of varsIn(text)) {
          if (byVar.has(v)) found.add(v);
          else if (plain.has(v) && depth < 3 && !seen.has(v)) { seen.add(v); walk(plain.get(v)!, depth + 1); }
        }
      };
      walk(r.body, 0);
      return [...found].map(v => keyOf(byVar.get(v)!));
    };
    const ids = emit(ctx, res, refsOf);
    const id = (v: string) => { const c = byVar.get(v); return c && ids.get(keyOf(c)); };
    // grants and event sources, usually written after the construct
    for (const f of files) for (const [i, l] of (await fs.lines(f)).entries()) {
      if (!/\.grant|addEventSource|LambdaIntegration/.test(l)) continue;
      const ev: Evidence = { file: f, line: i + 1, snippet: l, extractor: tool };
      const c = { file: f };
      for (const m of l.matchAll(/\b(\w+)\.grant\w*\(\s*(\w+)/g)) { const res = id(m[1]), who = id(m[2]); if (res && who) b.edge({ from: who, to: res, kind: dataish(b.get(res)?.kind), confidence: .85, evidence: ev }); }
      for (const m of l.matchAll(/\b(\w+)\.addEventSource\(\s*new\s+[\w.]*?(\w+)EventSource\(\s*(\w+)/g)) { const fn = id(m[1]), src = id(m[3]); if (fn && src) b.edge({ from: src, to: fn, kind: 'async', protocol: 'event source', confidence: .9, evidence: ev }); }
      for (const m of l.matchAll(/LambdaIntegration\(\s*(?:['"][^'"]*['"]\s*,\s*)?(\w+)/g)) {
        const fn = id(m[1]); const api = all.find(a => ids.get(keyOf(a)) && b.get(ids.get(keyOf(a))!)?.tech === 'API Gateway' && a.file === c.file);
        if (fn && api) b.edge({ from: ids.get(keyOf(api))!, to: fn, kind: 'sync', protocol: 'https', confidence: .85, evidence: ev });
      }
    }
  }
}

export async function cdk(ctx: Ctx) {
  const roots = ctx.fs.named(/^cdk\.json$/).map(f => (path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f)));
  await codeIac(ctx, 'cdk', roots, l => {
    const m = l.match(/(?:(?:(?:const|let|var)\s+(\w+)|(?:this|self)\.(\w+)|^\s*(\w+))\s*(?::\s*[\w.<>]+\s*)?=\s*)?(?:new\s+)?([\w.]+?)(?:\.Builder\.create)?\(\s*(?:this|self|scope|stack)\s*,\s*['"]([^'"]+)['"]/);
    if (!m) return undefined;
    const cls = m[4].split('.').slice(-2).join('.');
    const type = CDK.find(([re]) => re.test(cls) || re.test(cls.split('.').pop()!))?.[1];
    return { v: m[1] ?? m[2] ?? m[3], type, label: m[5] };
  });
}

export async function pulumi(ctx: Ctx) {
  const { fs } = ctx;
  const roots = fs.named(/^Pulumi\.ya?ml$/).map(f => (path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f)));
  await codeIac(ctx, 'pulumi', roots, (l, file) => {
    // TypeScript / Python: new aws.rds.Instance("db", ...) ; Go: rds.NewInstance(ctx, "db", ...)
    let m = l.match(/(?:(?:const|let|var)\s+(\w+)\s*=\s*|^\s*(\w+)\s*=\s*)?(?:new\s+)?((?:aws|awsx|gcp|azure|cloudflare|digitalocean|k8s|kubernetes)(?:\.[\w]+)+)\(\s*['"]([^'"]+)['"]/);
    if (m) return { v: m[1] ?? m[2], type: pulumiType(m[3]), label: m[4] };
    m = l.match(/(\w+)(?:\s*,\s*\w+)?\s*:?=\s*(\w+)\.New(\w+)\(\s*ctx\s*,\s*"([^"]+)"/);
    if (m && file.endsWith('.go')) return { v: m[1], type: pulumiType(`aws.${m[2]}.${m[3]}`), label: m[4] };
    return undefined;
  });
  // Pulumi YAML programs: resources with `type: aws:rds:Instance`
  for (const f of fs.named(/^Pulumi\.ya?ml$/)) {
    let doc: any; try { doc = YAML.parse(await fs.text(f)); } catch { continue; }
    const resources: Record<string, any> = doc?.resources; if (!resources) continue;
    const lines = await fs.lines(f);
    const res: Resource[] = Object.entries(resources).map(([name, r]) => {
      const i = lines.findIndex(l => new RegExp(`^\\s+${name}:`).test(l));
      const token = String(r?.type ?? '').replace(/^(\w+):(\w+)(?:\/\w+)?:(\w+)$/, '$1.$2.$3');
      return { key: name, type: pulumiType(token) ?? '', label: r?.properties?.name ?? name, body: JSON.stringify(r?.properties ?? {}),
        ev: { file: f, line: i + 1 || undefined, snippet: lines[i], extractor: 'pulumi' }, codePaths: [], base: path.posix.dirname(f), tool: 'pulumi' };
    });
    emit(ctx, res, r => [...r.body.matchAll(/\$\{(\w+)[.}]/g)].map(m => m[1]).filter(n => n in resources));
  }
}
