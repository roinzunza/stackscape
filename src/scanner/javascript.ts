import { parse } from '@babel/parser';
import type * as t from '@babel/types';
import type { Entity } from '../shared/system.ts';
import { evidence, type Discovery } from './execution.ts';

function name(n?: t.Node | null): string {
  if (n?.type === 'ThisExpression') return 'this';
  if (n?.type === 'Identifier') return n.name;
  if (n?.type === 'MemberExpression' && !n.computed) {
    const base = name(n.object);
    if (base) return base + '.' + name(n.property);
  }
  return '';
}
function typeName(n?: t.Node | null): string {
  if (n?.type === 'TSTypeAnnotation') return typeName(n.typeAnnotation);
  if (n?.type === 'TSTypeReference') {
    const label = name(n.typeName);
    if (label === 'Promise') return typeName(n.typeParameters?.params[0]);
    return label;
  }
  return n?.type.match(/^TS(String|Number|Boolean)Keyword$/)?.[1].toLowerCase() ?? 'unknown';
}
function mapping(n?: t.Node | null) {
  if (n?.type !== 'ObjectExpression') return;
  return Object.fromEntries(
    n.properties.flatMap((p) =>
      p.type === 'ObjectProperty' && !p.computed && name(p.key)
        ? [[name(p.key), name(p.value) || (p.value.type === 'CallExpression' ? name(p.value.callee) + '(…)' : 'unknown')]]
        : []
    )
  );
}
type Tail = { node: Entity; branch?: string };
const branch = (tails: Tail[], label: string) => tails.map(({ node }) => ({ node, branch: label }));

export function javascript(g: Discovery, file: string, lines: string[], owner?: string) {
  const ast = parse(lines.join('\n'), {
    sourceType: 'unambiguous',
    attachComment: false,
    plugins: [
      'decorators-legacy',
      ...(/\.tsx?$/.test(file) ? ['typescript' as const] : []),
      ...(!file.endsWith('.ts') ? ['jsx' as const] : []),
    ],
  });
  const ev = (n: t.Node, s: string) => evidence(file, lines, n.loc!.start.line, n.loc!.end.line, s);
  const body = ast.program.body;
  for (const n of body)
    if (n.type === 'ImportDeclaration') {
      for (const s of n.specifiers)
        if (s.type === 'ImportSpecifier') g.import(file, s.local.name, n.source.value, name(s.imported));
    }

  const injections = new Map<string, string>();
  function signature(f: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | t.ClassMethod) {
    const args = f.params;
    const request = args[0]?.type === 'Identifier' ? args[0] : undefined;
    return {
      parameters: f.params.map((p) => name(p) || '?').join(','),
      ...(request?.typeAnnotation ? { request: typeName(request.typeAnnotation) } : {}),
      ...(f.returnType ? { response: typeName(f.returnType) } : {}),
    };
  }

  function visit(n: t.Node | null | undefined, tails: Tail[], scope: string): Tail[] {
    if (!n || !tails.length) return tails;
    const emit = (op: Entity, returning = false) => {
      for (const t of tails)
        g.link(
          t.node,
          op,
          returning ? 'returns' : op.kind === 'transformation' ? 'transforms' : 'flowsTo',
          op.evidence[0],
          t.branch
        );
      return [{ node: op }];
    };
    switch (n.type) {
      case 'BlockStatement':
        for (const s of n.body) tails = visit(s, tails, scope);
        break;
      case 'ExpressionStatement':
        return visit(n.expression, tails, scope);
      case 'AwaitExpression':
        return visit(n.argument, tails, scope);
      case 'AssignmentExpression':
        return visit(n.right, tails, scope);
      case 'VariableDeclaration':
        for (const v of n.declarations) {
          tails = visit(v.init, tails, scope);
          const map = mapping(v.init);
          if (map && tails.length) {
            const op = g.add('transformation', name(v.id) || 'object', ev(v, 'object'), owner, scope);
            op.mapping = map;
            tails = emit(op);
          }
        }
        break;
      case 'ThrowStatement':
      case 'ReturnStatement': {
        tails = visit(n.argument, tails, scope);
        if (!tails.length) return [];
        const label = n.type === 'ReturnStatement' ? 'return' : 'throw';
        const op = g.add('operation', label, ev(n, label), owner, scope);
        op.mapping = mapping(n.argument);
        op.details = { direction: label === 'throw' ? 'error' : 'return' };
        emit(op, true);
        return [];
      }
      case 'IfStatement':
      case 'ConditionalExpression': {
        const gate = g.add('operation', 'condition', ev(n.test, 'condition'), owner, scope);
        // Capture a restricted comparison, never retain executable source or literal strings.
        const test = n.test;
        let field = name(test),
          operator = 'truthy',
          value = '';
        if (test.type === 'UnaryExpression' && test.operator === '!') {
          field = name(test.argument);
          operator = 'falsy';
        }
        if (
          test.type === 'BinaryExpression' &&
          ['===', '!==', '>', '<', '>=', '<='].includes(test.operator) &&
          (test.right.type === 'NumericLiteral' || test.right.type === 'BooleanLiteral')
        ) {
          field = name(test.left);
          operator = test.operator;
          value = String(test.right.value);
        }
        if (field && !/secret|token|password|auth|cookie|key|credential/i.test(field))
          gate.details = { field, operator, value, control: 'branch' };
        const at = emit(gate);
        return [...visit(n.consequent, branch(at, 'then'), scope), ...visit(n.alternate, branch(at, 'else'), scope)];
      }
      case 'TryStatement': {
        const at = emit(g.add('operation', 'try', ev(n, 'try'), owner, scope));
        const normal = visit(n.block, branch(at, 'success'), scope);
        const failed = n.handler ? visit(n.handler.body, branch(at, 'catch'), scope) : [];
        return visit(n.finalizer, [...normal, ...failed], scope);
      }
      case 'CallExpression': {
        const callee = name(n.callee) || 'dynamic call';
        const [arg, options] = n.arguments;
        if (callee === 'Promise.all' && arg?.type === 'ArrayExpression') {
          const at = emit(g.add('operation', callee, ev(n, callee), owner, scope));
          const ends = arg.elements.flatMap((x, i) => visit(x, branch(at, 'parallel ' + (i + 1)), scope));
          tails = ends.length ? ends : at;
          const join = g.add('operation', 'join', ev(n, callee), owner, scope);
          join.details = { control: 'join' };
          return emit(join);
        }
        for (const a of n.arguments) tails = visit(a, tails, scope);
        const op = g.operation(callee, arg?.type === 'StringLiteral' ? arg.value : undefined, ev(n, callee), owner, scope);
        const d = op.details!;
        const member = callee.match(/^this\.(?:(\w+)\.)?(\w+)$/);
        if (member) {
          const cls = member[1] ? injections.get(member[1]) : scope.split('.')[0];
          if (cls) g.reference(op, cls + '.' + member[2]);
        }
        if (/^(?:authenticate|authorize|requireAuth|verifyToken|validate|validateRequest)$/.test(callee))
          d.check = callee.startsWith('validate') ? 'validation' : 'authorization';
        if (d.database && n.typeParameters?.type === 'TSTypeParameterInstantiation') {
          const type = typeName(n.typeParameters.params[0]);
          if (type !== 'unknown') d.resultSchema = type;
        }
        const params = n.arguments.map(
          (a) => name(a) || (a.type === 'ArrayExpression' ? a.elements.map((x) => name(x) || '?').join(', ') : '?')
        );
        if (params.length) d.arguments = params.join(' · ').slice(0, 240);
        op.mapping = mapping(d.topic ? options : arg);
        if (callee === 'fetch') {
          if (!options) d.http = 'GET';
          if (options?.type === 'ObjectExpression')
            for (const p of options.properties)
              if (p.type === 'ObjectProperty') {
                if (
                  name(p.key) === 'method' &&
                  p.value.type === 'StringLiteral' &&
                  /^(GET|PUT|POST|DELETE|PATCH)$/i.test(p.value.value)
                )
                  d.http = p.value.value.toUpperCase();
                if (name(p.key) === 'body') op.mapping = mapping(p.value);
              }
        }
        if (d.cache === 'setex' && options?.type === 'NumericLiteral') d.ttlSeconds = String(options.value);
        return emit(op, d.direction === 'response');
      }
    }
    return tails;
  }

  for (const statement of body) {
    const n =
      statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    if (!n) continue;
    const members =
      n.type === 'TSInterfaceDeclaration'
        ? n.body.body
        : n.type === 'TSTypeAliasDeclaration' && n.typeAnnotation.type === 'TSTypeLiteral'
          ? n.typeAnnotation.members
          : undefined;
    if (members && 'id' in n && n.id) {
      const label = name(n.id);
      g.schema(
        label,
        members.flatMap((m) =>
          m.type === 'TSPropertySignature' && !m.computed && name(m.key)
            ? [[name(m.key), typeName(m.typeAnnotation), ev(m, name(m.key))]]
            : []
        ),
        ev(n, label),
        owner
      );
    }
    const fn = (label: string, f: t.FunctionDeclaration | t.ArrowFunctionExpression | t.FunctionExpression | t.ClassMethod) => {
      const node = g.add(f.type === 'ClassMethod' ? 'method' : 'function', label, ev(f, label), owner);
      node.details = signature(f);
      visit(f.body, [{ node }], label);
      return node;
    };
    if (n.type === 'FunctionDeclaration' && n.id) fn(n.id.name, n);
    if (n.type === 'ClassDeclaration') {
      const decorator = (list: t.Decorator[] | null | undefined, re: RegExp) => {
        for (const item of list ?? []) {
          const expr = item.expression;
          if (expr.type !== 'CallExpression' || !re.test(name(expr.callee))) continue;
          const arg = expr.arguments[0];
          if (!arg || arg.type === 'StringLiteral') return { key: name(expr.callee), path: arg?.value ?? '', item };
        }
      };
      const base = decorator(n.decorators, /^Controller$/);
      for (const m of n.body.body)
        if (m.type === 'ClassMethod' && m.kind === 'constructor') {
          for (const arg of m.params)
            if (arg.type === 'TSParameterProperty' && arg.parameter.type === 'Identifier')
              injections.set(arg.parameter.name, typeName(arg.parameter.typeAnnotation));
        }
      for (const m of n.body.body)
        if (m.type === 'ClassMethod') {
          const handler = fn(name(n.id) + '.' + name(m.key), m);
          const route = decorator(m.decorators, /^(Get|Post|Put|Patch|Delete)$/);
          if (!base || !route) continue;
          const path = '/' + [base.path, route.path].join('/').split('/').filter(Boolean).join('/');
          if (!/^\/[\w/:.{}*-]{0,160}$/.test(path)) continue;
          const method = route.key.toUpperCase();
          const entry = g.add('endpoint', method + ' ' + path, ev(m, route.key), owner);
          entry.entry = true;
          entry.details = { method, path, ...handler.details };
          g.link(entry, handler, 'calls');
        }
      injections.clear();
    }
    if (n.type === 'VariableDeclaration')
      for (const v of n.declarations) {
        if (v.init?.type === 'ArrowFunctionExpression' || v.init?.type === 'FunctionExpression') fn(name(v.id), v.init);
      }
    if (n.type !== 'ExpressionStatement' || n.expression.type !== 'CallExpression') continue;
    const call = n.expression,
      callee = name(call.callee);
    const route = callee.match(/^(?:app|router|fastify|server)\.(get|post|put|patch|delete)$/);
    const consume = /\.(subscribe|consume|on)$/.test(callee);
    const job = callee === 'cron.schedule';
    const [arg] = call.arguments,
      handler = call.arguments.at(-1);
    if ((!route && !consume && !job) || arg?.type !== 'StringLiteral' || !handler || call.arguments.length < 2) continue;
    const value = arg.value;
    if (route ? !/^\/[\w/:.{}*-]{0,160}$/.test(value) : !/^[\w.*/ ,\-]{1,80}$/.test(value)) continue;
    const method = route?.[1].toUpperCase();
    const label = (method ?? (job ? 'schedule' : 'consume')) + ' ' + value;
    const entry = g.add(route ? 'endpoint' : job ? 'job' : 'worker', label, ev(call, callee), owner);
    entry.entry = true;
    entry.details = method ? { method, path: value } : {};
    if (consume) g.message(entry, value, true);
    let parent = entry;
    if (route)
      for (const arg of call.arguments.slice(1, -1)) {
        if (arg.type !== 'Identifier') continue;
        const middleware = g.add('operation', arg.name, ev(arg, arg.name), owner, label);
        middleware.details = { middleware: arg.name };
        if (/auth|verifyToken/i.test(arg.name)) middleware.details.check = 'authorization';
        if (/validat/i.test(arg.name)) middleware.details.check = 'validation';
        g.link(parent, middleware, 'flowsTo');
        g.reference(middleware, arg.name);
        parent = middleware;
      }
    if (handler.type === 'Identifier') {
      if (parent === entry) g.reference(entry, handler.name);
      else {
        const call = g.add('operation', handler.name, ev(handler, handler.name), owner, label);
        g.link(parent, call, 'flowsTo');
        g.reference(call, handler.name);
      }
    }
    if (handler.type === 'ArrowFunctionExpression' || handler.type === 'FunctionExpression') {
      entry.details = { ...entry.details, ...signature(handler) };
      visit(handler.body, [{ node: parent }], label);
    }
  }
}
