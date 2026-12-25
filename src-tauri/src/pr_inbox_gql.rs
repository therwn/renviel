//! Test only: checks the review-thread queries in `pr_inbox.rs` against an
//! excerpt of GitHub's public GraphQL schema, and the hand-written `gh api
//! graphql` answers in its tests against those queries.
//!
//! No answer in those tests was recorded from GitHub (the ignored
//! `real_gh_review_threads` does that, with a signed-in gh). What this
//! proves instead: every field, argument, input field and variable type the
//! queries use exists in the schema with that type, and every fixture has
//! exactly the shape GraphQL's rules give an answer to that query under that
//! schema (each selected field present, nulls only where the schema allows
//! them, scalars and enums of the right kind, an inline fragment's fields
//! either all there or all absent). A wrong field name, a wrong input field
//! or a fixture GitHub couldn't send fails here, offline.

use std::collections::HashMap;

/// Transcribed by hand from GitHub's GraphQL reference
/// (docs.github.com/en/graphql/reference: pulls, meta, repos; read
/// 2026-12-07): only the types and fields the queries touch, with the types
/// and nullability printed there. Fields left out are fields not asked for.
pub const SCHEMA: &str = r#"
type Query {
  node(id: ID!): Node
  repository(owner: String!, name: String!, followRenames: Boolean): Repository
}
type Mutation {
  addPullRequestReviewThreadReply(input: AddPullRequestReviewThreadReplyInput!): AddPullRequestReviewThreadReplyPayload
  resolveReviewThread(input: ResolveReviewThreadInput!): ResolveReviewThreadPayload
  unresolveReviewThread(input: UnresolveReviewThreadInput!): UnresolveReviewThreadPayload
}
interface Node { id: ID! }
interface Actor { login: String! url: URI! }
type Repository implements Node {
  id: ID!
  nameWithOwner: String!
  pullRequest(number: Int!): PullRequest
}
type PullRequest implements Node {
  id: ID!
  number: Int!
  repository: Repository!
  reviewThreads(after: String, before: String, first: Int, last: Int): PullRequestReviewThreadConnection!
}
type PullRequestReviewThreadConnection {
  nodes: [PullRequestReviewThread]
  totalCount: Int!
}
type PullRequestReviewThread implements Node {
  comments(after: String, before: String, first: Int, last: Int, skip: Int): PullRequestReviewCommentConnection!
  id: ID!
  isCollapsed: Boolean!
  isOutdated: Boolean!
  isResolved: Boolean!
  line: Int
  originalLine: Int
  originalStartLine: Int
  path: String!
  pullRequest: PullRequest!
  repository: Repository!
  startLine: Int
  viewerCanReply: Boolean!
  viewerCanResolve: Boolean!
  viewerCanUnresolve: Boolean!
}
type PullRequestReviewCommentConnection {
  nodes: [PullRequestReviewComment]
  totalCount: Int!
}
type PullRequestReviewComment implements Node {
  author: Actor
  body: String!
  createdAt: DateTime!
  id: ID!
  state: PullRequestReviewCommentState!
  url: URI!
}
enum PullRequestReviewCommentState { PENDING SUBMITTED }
enum PullRequestReviewThreadResolutionReason { }
input AddPullRequestReviewThreadReplyInput {
  body: String!
  clientMutationId: String
  pullRequestReviewId: ID
  pullRequestReviewThreadId: ID!
}
type AddPullRequestReviewThreadReplyPayload {
  clientMutationId: String
  comment: PullRequestReviewComment
}
input ResolveReviewThreadInput {
  clientMutationId: String
  resolutionReason: PullRequestReviewThreadResolutionReason
  threadId: ID!
}
type ResolveReviewThreadPayload {
  clientMutationId: String
  thread: PullRequestReviewThread
}
input UnresolveReviewThreadInput {
  clientMutationId: String
  threadId: ID!
}
type UnresolveReviewThreadPayload {
  clientMutationId: String
  thread: PullRequestReviewThread
}
scalar DateTime
scalar URI
"#;

/* ---------------------------------------------------------------- tokens */

fn tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let c: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() || ch == ',' {
            i += 1;
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            let st = i;
            while i < c.len() && (c[i].is_ascii_alphanumeric() || c[i] == '_') {
                i += 1;
            }
            out.push(c[st..i].iter().collect());
        } else if ch == '.' && c.get(i + 1) == Some(&'.') && c.get(i + 2) == Some(&'.') {
            out.push("...".into());
            i += 3;
        } else {
            out.push(ch.to_string());
            i += 1;
        }
    }
    out
}

struct Toks {
    t: Vec<String>,
    i: usize,
}

impl Toks {
    fn new(s: &str) -> Self {
        Toks { t: tokens(s), i: 0 }
    }
    fn peek(&self) -> Option<&str> {
        self.t.get(self.i).map(String::as_str)
    }
    fn next(&mut self) -> Result<String, String> {
        let t = self.t.get(self.i).cloned().ok_or("unexpected end")?;
        self.i += 1;
        Ok(t)
    }
    fn eat(&mut self, want: &str) -> bool {
        if self.peek() == Some(want) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expect(&mut self, want: &str) -> Result<(), String> {
        let got = self.next()?;
        if got == want {
            Ok(())
        } else {
            Err(format!("expected `{want}`, got `{got}`"))
        }
    }
}

/* ------------------------------------------------------------------ types */

#[derive(Clone, Debug, PartialEq)]
enum Ty {
    Named(String, bool),
    List(Box<Ty>, bool),
}

impl Ty {
    fn nonnull(&self) -> bool {
        match self {
            Ty::Named(_, n) | Ty::List(_, n) => *n,
        }
    }
}

fn ty(t: &mut Toks) -> Result<Ty, String> {
    let inner = if t.eat("[") {
        let e = ty(t)?;
        t.expect("]")?;
        Ty::List(Box::new(e), false)
    } else {
        Ty::Named(t.next()?, false)
    };
    let nn = t.eat("!");
    Ok(match inner {
        Ty::Named(n, _) => Ty::Named(n, nn),
        Ty::List(e, _) => Ty::List(e, nn),
    })
}

#[derive(Debug, Default)]
struct Field {
    args: HashMap<String, Ty>,
    ty: Option<Ty>,
}

#[derive(Debug)]
enum Kind {
    Object(Vec<String>),
    Interface,
    Input,
    Enum(Vec<String>),
    Scalar,
}

#[derive(Debug)]
pub struct Def {
    kind: Kind,
    fields: HashMap<String, Field>,
}

pub type Schema = HashMap<String, Def>;

pub fn schema(sdl: &str) -> Result<Schema, String> {
    let mut t = Toks::new(sdl);
    let mut out = Schema::new();
    for builtin in ["Int", "Float", "String", "Boolean", "ID"] {
        out.insert(builtin.into(), Def { kind: Kind::Scalar, fields: HashMap::new() });
    }
    while let Some(kw) = t.peek().map(str::to_string) {
        t.i += 1;
        let name = t.next()?;
        let kind = match kw.as_str() {
            "scalar" => {
                out.insert(name, Def { kind: Kind::Scalar, fields: HashMap::new() });
                continue;
            }
            "enum" => {
                t.expect("{")?;
                let mut vals = Vec::new();
                while !t.eat("}") {
                    vals.push(t.next()?);
                }
                out.insert(name, Def { kind: Kind::Enum(vals), fields: HashMap::new() });
                continue;
            }
            "type" => {
                let mut imp = Vec::new();
                if t.eat("implements") {
                    imp.push(t.next()?);
                    while t.eat("&") {
                        imp.push(t.next()?);
                    }
                }
                Kind::Object(imp)
            }
            "interface" => Kind::Interface,
            "input" => Kind::Input,
            k => return Err(format!("unknown definition `{k}`")),
        };
        t.expect("{")?;
        let mut fields = HashMap::new();
        while !t.eat("}") {
            let f = t.next()?;
            let mut args = HashMap::new();
            if t.eat("(") {
                while !t.eat(")") {
                    let a = t.next()?;
                    t.expect(":")?;
                    args.insert(a, ty(&mut t)?);
                }
            }
            t.expect(":")?;
            fields.insert(f, Field { args, ty: Some(ty(&mut t)?) });
        }
        out.insert(name, Def { kind, fields });
    }
    Ok(out)
}

/* ---------------------------------------------------------------- queries */

#[derive(Debug, Clone)]
enum Value {
    Var(String),
    Int,
    Obj(Vec<(String, Value)>),
}

#[derive(Debug, Clone)]
enum Sel {
    Field { name: String, args: Vec<(String, Value)>, sel: Vec<Sel> },
    Fragment { on: String, sel: Vec<Sel> },
}

#[derive(Debug)]
struct Op {
    root: String,
    vars: HashMap<String, Ty>,
    sel: Vec<Sel>,
}

fn value(t: &mut Toks) -> Result<Value, String> {
    if t.eat("$") {
        return Ok(Value::Var(t.next()?));
    }
    if t.eat("{") {
        let mut v = Vec::new();
        while !t.eat("}") {
            let k = t.next()?;
            t.expect(":")?;
            v.push((k, value(t)?));
        }
        return Ok(Value::Obj(v));
    }
    let lit = t.next()?;
    if lit.chars().all(|c| c.is_ascii_digit()) {
        Ok(Value::Int)
    } else {
        Err(format!("value `{lit}` isn't a variable, an object or a number"))
    }
}

fn selection(t: &mut Toks) -> Result<Vec<Sel>, String> {
    t.expect("{")?;
    let mut out = Vec::new();
    while !t.eat("}") {
        if t.eat("...") {
            t.expect("on")?;
            let on = t.next()?;
            out.push(Sel::Fragment { on, sel: selection(t)? });
            continue;
        }
        let name = t.next()?;
        let mut args = Vec::new();
        if t.eat("(") {
            while !t.eat(")") {
                let a = t.next()?;
                t.expect(":")?;
                args.push((a, value(t)?));
            }
        }
        let sel = if t.peek() == Some("{") { selection(t)? } else { Vec::new() };
        out.push(Sel::Field { name, args, sel });
    }
    Ok(out)
}

fn operation(q: &str) -> Result<Op, String> {
    let mut t = Toks::new(q);
    let root = match t.next()?.as_str() {
        "query" => "Query",
        "mutation" => "Mutation",
        o => return Err(format!("`{o}` isn't an operation")),
    }
    .to_string();
    let mut vars = HashMap::new();
    if t.eat("(") {
        while !t.eat(")") {
            t.expect("$")?;
            let v = t.next()?;
            t.expect(":")?;
            vars.insert(v, ty(&mut t)?);
        }
    }
    let sel = selection(&mut t)?;
    if let Some(rest) = t.peek() {
        return Err(format!("text after the operation: `{rest}`"));
    }
    Ok(Op { root, vars, sel })
}

/* ------------------------------------------------------ query vs. schema */

fn named(t: &Ty) -> &str {
    match t {
        Ty::Named(n, _) => n,
        Ty::List(e, _) => named(e),
    }
}

fn implements(s: &Schema, object: &str, iface: &str) -> bool {
    object == iface || matches!(s.get(object).map(|d| &d.kind), Some(Kind::Object(imp)) if imp.iter().any(|i| i == iface))
}

/// A variable of type `var` may be passed where `want` is expected.
fn var_fits(var: &Ty, want: &Ty) -> bool {
    match (var, want) {
        (Ty::Named(a, an), Ty::Named(b, bn)) => a == b && (*an || !bn),
        (Ty::List(a, an), Ty::List(b, bn)) => var_fits(a, b) && (*an || !bn),
        _ => false,
    }
}

fn check_value(s: &Schema, op: &Op, used: &mut Vec<String>, v: &Value, want: &Ty, at: &str) -> Result<(), String> {
    match v {
        Value::Var(name) => {
            let have = op.vars.get(name).ok_or(format!("{at}: ${name} isn't declared"))?;
            used.push(name.clone());
            if var_fits(have, want) {
                Ok(())
            } else {
                Err(format!("{at}: ${name} is {have:?}, the schema wants {want:?}"))
            }
        }
        Value::Int if named(want) == "Int" && matches!(want, Ty::Named(..)) => Ok(()),
        Value::Int => Err(format!("{at}: a number where the schema wants {want:?}")),
        Value::Obj(fields) => {
            let tn = named(want);
            let d = s.get(tn).filter(|d| matches!(d.kind, Kind::Input)).ok_or(format!("{at}: {tn} isn't an input type"))?;
            for (k, fv) in fields {
                let f = d.fields.get(k).ok_or(format!("{at}: {tn} has no field `{k}`"))?;
                check_value(s, op, used, fv, f.ty.as_ref().unwrap(), &format!("{at}.{k}"))?;
            }
            for (k, f) in &d.fields {
                if f.ty.as_ref().unwrap().nonnull() && !fields.iter().any(|(n, _)| n == k) {
                    return Err(format!("{at}: {tn}.{k} is required"));
                }
            }
            Ok(())
        }
    }
}

fn check_sel(s: &Schema, op: &Op, used: &mut Vec<String>, parent: &str, sel: &[Sel], at: &str) -> Result<(), String> {
    let d = s.get(parent).ok_or(format!("{at}: no type {parent}"))?;
    if sel.is_empty() {
        return Err(format!("{at}: {parent} needs a selection"));
    }
    for x in sel {
        match x {
            Sel::Fragment { on, sel } => {
                let ok = match (&d.kind, s.get(on).map(|d| &d.kind)) {
                    (Kind::Interface, Some(Kind::Object(_))) => implements(s, on, parent),
                    (Kind::Object(_), Some(_)) => on == parent,
                    _ => false,
                };
                if !ok {
                    return Err(format!("{at}: `... on {on}` can't apply to {parent}"));
                }
                check_sel(s, op, used, on, sel, &format!("{at}(on {on})"))?;
            }
            Sel::Field { name, args, sel } => {
                let here = format!("{at}.{name}");
                let f = d.fields.get(name).ok_or(format!("{here}: {parent} has no field `{name}`"))?;
                for (a, v) in args {
                    let want = f.args.get(a).ok_or(format!("{here}: no argument `{a}`"))?;
                    check_value(s, op, used, v, want, &format!("{here}({a})"))?;
                }
                for (a, want) in &f.args {
                    if want.nonnull() && !args.iter().any(|(n, _)| n == a) {
                        return Err(format!("{here}: argument `{a}` is required"));
                    }
                }
                let fty = f.ty.as_ref().unwrap();
                let tn = named(fty);
                match s.get(tn).map(|d| &d.kind) {
                    Some(Kind::Scalar | Kind::Enum(_)) if sel.is_empty() => {}
                    Some(Kind::Scalar | Kind::Enum(_)) => return Err(format!("{here}: {tn} has no fields")),
                    Some(Kind::Object(_) | Kind::Interface) => check_sel(s, op, used, tn, sel, &here)?,
                    _ => return Err(format!("{here}: type {tn} isn't in the excerpt")),
                }
            }
        }
    }
    Ok(())
}

/// The query is valid against the schema: every field, argument, input
/// field and variable type exists as used, and every variable is used.
pub fn check_query(s: &Schema, q: &str) -> Result<(), String> {
    let op = operation(q)?;
    let mut used = Vec::new();
    check_sel(s, &op, &mut used, &op.root, &op.sel, &op.root)?;
    for v in op.vars.keys() {
        if !used.contains(v) {
            return Err(format!("${v} is declared but not used"));
        }
    }
    Ok(())
}

/* --------------------------------------------------- answer vs. the query */

fn check_leaf(s: &Schema, tn: &str, v: &serde_json::Value, at: &str) -> Result<(), String> {
    let ok = match (tn, s.get(tn).map(|d| &d.kind)) {
        ("Int", _) => v.is_i64() || v.is_u64(),
        ("Float", _) => v.is_number(),
        ("Boolean", _) => v.is_boolean(),
        (_, Some(Kind::Enum(vals))) => v.as_str().is_some_and(|x| vals.iter().any(|e| e == x)),
        // String, ID and the custom scalars (DateTime, URI) are strings in JSON
        _ => v.is_string(),
    };
    if ok {
        Ok(())
    } else {
        Err(format!("{at}: {v} isn't a {tn}"))
    }
}

fn check_value_of(s: &Schema, t: &Ty, sel: &[Sel], v: &serde_json::Value, at: &str) -> Result<(), String> {
    if v.is_null() {
        return if t.nonnull() { Err(format!("{at}: null, the schema says never")) } else { Ok(()) };
    }
    match t {
        Ty::List(e, _) => {
            let a = v.as_array().ok_or(format!("{at}: not a list"))?;
            a.iter().enumerate().try_for_each(|(i, x)| check_value_of(s, e, sel, x, &format!("{at}[{i}]")))
        }
        Ty::Named(tn, _) => match s.get(tn.as_str()).map(|d| &d.kind) {
            Some(Kind::Object(_) | Kind::Interface) => check_object(s, tn, sel, v, at),
            _ => check_leaf(s, tn, v, at),
        },
    }
}

/// `v` is what GraphQL answers for `sel` on a value of type `parent`.
fn check_object(s: &Schema, parent: &str, sel: &[Sel], v: &serde_json::Value, at: &str) -> Result<(), String> {
    let o = v.as_object().ok_or(format!("{at}: not an object"))?;
    let d = s.get(parent).ok_or(format!("{at}: no type {parent}"))?;
    let mut allowed: Vec<&str> = Vec::new();
    for x in sel {
        match x {
            Sel::Field { name, sel, .. } => {
                allowed.push(name);
                let f = &d.fields[name];
                let val = o.get(name).ok_or(format!("{at}: `{name}` is missing (GraphQL always answers a selected field)"))?;
                check_value_of(s, f.ty.as_ref().unwrap(), sel, val, &format!("{at}.{name}"))?;
            }
            Sel::Fragment { on, sel } => {
                let names: Vec<&str> = sel
                    .iter()
                    .filter_map(|f| match f {
                        Sel::Field { name, .. } => Some(name.as_str()),
                        Sel::Fragment { .. } => None,
                    })
                    .collect();
                let present = names.iter().filter(|n| o.contains_key(**n)).count();
                allowed.extend(&names);
                if present == names.len() {
                    // the object is an `on` (an interface answer only then has these)
                    let sub: serde_json::Map<String, serde_json::Value> = names.iter().map(|n| (n.to_string(), o[*n].clone())).collect();
                    check_object(s, on, sel, &serde_json::Value::Object(sub), &format!("{at}(on {on})"))?;
                } else if present != 0 {
                    return Err(format!("{at}: only some fields of `... on {on}`"));
                }
            }
        }
    }
    if let Some(extra) = o.keys().find(|k| !allowed.contains(&k.as_str())) {
        return Err(format!("{at}: `{extra}` wasn't asked for"));
    }
    Ok(())
}

/// `answer` is a `gh api graphql` answer GitHub could give to `q`: a `data`
/// object of the query's shape under the schema.
pub fn check_answer(s: &Schema, q: &str, answer: &str) -> Result<(), String> {
    check_query(s, q)?;
    let op = operation(q)?;
    let v: serde_json::Value = serde_json::from_str(answer).map_err(|e| e.to_string())?;
    let o = v.as_object().ok_or("not an object")?;
    if let Some(k) = o.keys().find(|k| *k != "data") {
        return Err(format!("`{k}` beside `data`"));
    }
    let data = o.get("data").ok_or("no `data`")?;
    check_object(s, &op.root, &op.sel, data, "data")
}
