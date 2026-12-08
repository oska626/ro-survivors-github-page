import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync,spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {ciPolicy as decidePolicy,pullRequestFiles,UPSTREAM_REPOSITORY} from "../scripts/ci-policy.mjs";

// Existing publication fixtures assume a confirmed game-content change.
const ciPolicy=input=>decidePolicy({gameChanged:true,...input});

const upstreamPR={repository:UPSTREAM_REPOSITORY,eventName:"pull_request",ref:"refs/pull/12/merge"};

test("unchanged game content blocks deployment and full game tests on pushes and manual runs",()=>{
  for(const repository of [UPSTREAM_REPOSITORY,"a/fork"]){
    for(const eventName of ["push","workflow_dispatch"]){
      assert.deepEqual(ciPolicy({repository,eventName,ref:"refs/heads/main",gameChanged:false}),{fullTests:false,deploy:false});
    }
  }
});

test("an unknown content comparison cannot authorize a deployment",()=>{
  for(const eventName of ["push","workflow_dispatch"]){
    const input={repository:UPSTREAM_REPOSITORY,eventName,ref:"refs/heads/main"};
    assert.deepEqual(decidePolicy(input),{fullTests:true,deploy:false});
    assert.equal(ciPolicy({...input,gameChanged:null}).deploy,false);
    assert.equal(ciPolicy({...input,gameChanged:"true"}).deploy,false);
    assert.deepEqual(ciPolicy({...input,gameChanged:false,skipFullTests:true}),{fullTests:false,deploy:false});
  }
});

test("README, root Markdown, and documentation text and images keep PR validation lightweight",()=>{
  for(const changedFiles of [["README.md"],["CONTRIBUTING.md","README.zh-TW.md"],["README","LICENSE.txt"],["docs/guide.md","docs/images/github-sync-fork.png"],["docs/guide with\na newline.md"]]){
    assert.deepEqual(ciPolicy({...upstreamPR,changedFiles}),{fullTests:false,deploy:false});
  }
});

test("any code, CI, test, dependency, runtime asset, or unknown path keeps full PR tests",()=>{
  for(const path of ["scripts/ci-policy.mjs",".github/workflows/pages.yml","tests/ci-policy.test.mjs","package.json","package-lock.json","serve_local.py","ro-survivors-frontend-2026-12-02/index.html","ro-survivors-frontend-2026-12-02/README.md","ro-survivors-frontend-2026-12-02/assets/image.png","docs/example.js","other/guide.md","unknown.json","docs/../game.md"]){
    assert.deepEqual(ciPolicy({...upstreamPR,changedFiles:["README.md",path]}),{fullTests:true,deploy:false},path);
  }
});

test("missing, empty, or malformed change lists never skip upstream PR full tests",()=>{
  for(const changedFiles of [undefined,null,[],"README.md",[null],[{}],[""]]){
    assert.deepEqual(ciPolicy({...upstreamPR,changedFiles}),{fullTests:true,deploy:false});
  }
});

test("published content, not the current documentation file list, controls push and manual publication",()=>{
  for(const eventName of ["push","workflow_dispatch"]){
    assert.deepEqual(ciPolicy({...upstreamPR,eventName,ref:"refs/heads/main",changedFiles:["README.md"]}),{fullTests:true,deploy:eventName==="workflow_dispatch"});
  }
});

function withShallowPR(change,verify){
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-pr-"));
  const source=join(directory,"source"),checkout=join(directory,"checkout");
  mkdirSync(source);
  const git=(...args)=>execFileSync("git",args,{cwd:source,encoding:"utf8",stdio:"pipe"});
  const write=(path,body)=>writeFileSync(join(source,path),body);
  try{
    git("init","-b","main");
    git("config","user.name","CI test");
    git("config","user.email","ci-test@example.invalid");
    mkdirSync(join(source,"docs"));
    write("README.md","Original README\n");
    write("game.js","export const value = 1;\n");
    write("docs/old.md","Existing documentation\n");
    git("add",".");git("commit","-m","Base");
    git("checkout","-b","feature");
    change({git,write,source});
    git("checkout","main");
    write("base-only.js","export const unrelated = 1;\n");
    git("add",".");git("commit","-m","Unrelated base update");
    git("merge","--no-ff","feature","-m","Synthetic PR merge");
    execFileSync("git",["clone","--quiet","--no-local","--depth=2","--branch","main",source,checkout],{stdio:"pipe"});
    assert.equal(execFileSync("git",["rev-parse","--is-shallow-repository"],{cwd:checkout,encoding:"utf8"}).trim(),"true");
    verify(checkout);
  }finally{rmSync(directory,{recursive:true,force:true});}
}

test("a depth-two PR checkout detects earlier documentation commits, renames and deletions without base-only changes",()=>{
  withShallowPR(({git,write})=>{
    write("README.md","Updated README\n");git("add",".");git("commit","-m","Earlier README update");
    git("mv","docs/old.md","docs/guide with\na newline.md");git("add",".");git("commit","-m","Rename guide");
  },checkout=>{
    const changedFiles=pullRequestFiles(checkout);
    assert.deepEqual(changedFiles,["README.md","docs/guide with\na newline.md","docs/old.md"]);
    const output=join(checkout,"outputs");
    const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/ci-policy.mjs",import.meta.url))],{
      cwd:checkout,encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RO_CI_REPOSITORY:UPSTREAM_REPOSITORY,RO_CI_EVENT_NAME:"pull_request",RO_CI_REF:"refs/pull/12/merge"},
    });
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(output,"utf8"),"full_tests=false\ndeploy=false\n");
  });
});

test("an earlier code commit cannot hide behind a documentation-only head commit",()=>{
  withShallowPR(({git,write})=>{
    write("game.js","export const value = 2;\n");git("add",".");git("commit","-m","Earlier code update");
    write("README.md","Updated README\n");git("add",".");git("commit","-m","Latest README update");
  },checkout=>{
    const changedFiles=pullRequestFiles(checkout);
    assert.deepEqual(changedFiles,["README.md","game.js"]);
    assert.deepEqual(ciPolicy({...upstreamPR,changedFiles}),{fullTests:true,deploy:false});
  });
});

test("moving code into documentation or documentation into code still runs full tests",()=>{
  for(const [from,to] of [["game.js","docs/example.md"],["docs/old.md","example.js"]]){
    withShallowPR(({git})=>{
      git("mv",from,to);git("commit","-am","Move file");
    },checkout=>{
      const changedFiles=pullRequestFiles(checkout);
      assert.ok(changedFiles.includes(from));assert.ok(changedFiles.includes(to));
      assert.deepEqual(ciPolicy({...upstreamPR,changedFiles}),{fullTests:true,deploy:false});
    });
  }
});

test("missing PR merge parents fall back to full tests",()=>{
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-no-merge-"));
  try{
    const changedFiles=pullRequestFiles(directory);
    assert.equal(changedFiles,null);
    assert.deepEqual(ciPolicy({...upstreamPR,changedFiles}),{fullTests:true,deploy:false});
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test("upstream PRs receive full tests without a deployment, including PR merge refs",()=>{
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName:"pull_request",ref:"refs/pull/12/merge"}),{fullTests:true,deploy:false});
});

test("upstream pushes only validate while manual runs can publish",()=>{
  for(const eventName of ["push","workflow_dispatch"]){
    assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName,ref:"refs/heads/main"}),{fullTests:true,deploy:eventName==="workflow_dispatch"});
  }
});

test("an explicitly selected manual fast deployment skips full tests on the default branch",()=>{
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName:"workflow_dispatch",ref:"refs/heads/main",skipFullTests:true}),{fullTests:false,deploy:true});
});

test("the fast input cannot skip PR or push tests, or enable a feature-branch deployment",()=>{
  for(const [eventName,ref,deploy] of [["pull_request","refs/pull/8/merge",false],["push","refs/heads/main",false],["workflow_dispatch","refs/heads/feature",false]]){
    assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName,ref,skipFullTests:true}),{fullTests:true,deploy});
  }
});

test("downstream main only checks while published deploys without a default-branch change",()=>{
  for(const repository of ["irons163/ro-survivors-github-page","another-owner/custom-name"]){
    assert.deepEqual(ciPolicy({repository,eventName:"push",ref:"refs/heads/main"}),{fullTests:false,deploy:false});
    assert.deepEqual(ciPolicy({repository,eventName:"push",ref:"refs/heads/published"}),{fullTests:false,deploy:true});
  }
});

test("a customized fork publishes its chosen branch while upstream releases and other branches stay protected",()=>{
  const input={repository:"a/customized-fork",publicationBranch:"main"};
  for(const eventName of ["push","workflow_dispatch"]){
    assert.deepEqual(ciPolicy({...input,eventName,ref:"refs/heads/main"}),{fullTests:false,deploy:true});
    for(const ref of ["refs/heads/published","refs/heads/feature"]){
      assert.equal(ciPolicy({...input,eventName,ref}).deploy,false);
    }
    for(const gameChanged of [false,null]){
      assert.equal(ciPolicy({...input,eventName,ref:"refs/heads/main",gameChanged}).deploy,false);
    }
  }
  assert.equal(ciPolicy({...input,eventName:"pull_request",ref:"refs/pull/2/merge"}).deploy,false);
  assert.deepEqual(ciPolicy({...input,repository:UPSTREAM_REPOSITORY,eventName:"push",ref:"refs/heads/main"}),{fullTests:true,deploy:false});
});

test("the runner passes the configured fork publication branch to the deployment policy",()=>{
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-custom-fork-"));
  try{
    const output=join(directory,"outputs");
    const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/ci-policy.mjs",import.meta.url))],{
      encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RO_CI_REPOSITORY:"a/customized-fork",RO_CI_EVENT_NAME:"push",RO_CI_REF:"refs/heads/main",RO_CI_DEFAULT_BRANCH:"main",RO_CI_DEPLOY_BRANCH:"main",RO_CI_GAME_CHANGED:"true"},
    });
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(output,"utf8"),"full_tests=false\ndeploy=true\n");
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test("downstream PRs never publish, and a manual Pages run keeps its deployment behavior",()=>{
  const repository="a/fork";
  assert.deepEqual(ciPolicy({repository,eventName:"pull_request",ref:"refs/pull/2/merge"}),{fullTests:false,deploy:false});
  assert.deepEqual(ciPolicy({repository,eventName:"workflow_dispatch",ref:"refs/heads/main"}),{fullTests:false,deploy:false});
  assert.deepEqual(ciPolicy({repository,eventName:"workflow_dispatch",ref:"refs/heads/published"}),{fullTests:false,deploy:true});
});

test("branch identity is portable and upstream matching is case-insensitive but exact",()=>{
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY.toUpperCase(),eventName:"push",ref:"refs/heads/release",defaultBranch:"release"}),{fullTests:true,deploy:false});
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY+"-copy",eventName:"push",ref:"refs/heads/main"}),{fullTests:false,deploy:false});
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName:"push",ref:"refs/heads/feature"}),{fullTests:false,deploy:false});
  assert.deepEqual(ciPolicy({repository:UPSTREAM_REPOSITORY,eventName:"workflow_dispatch",ref:"refs/heads/feature"}),{fullTests:true,deploy:false});
});

test("the runner writes lowercase boolean outputs consumed by the workflow",()=>{
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-policy-"));
  try{
    const output=join(directory,"outputs");
    const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/ci-policy.mjs",import.meta.url))],{
      encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RO_CI_REPOSITORY:"irons163/ro-survivors-github-page",RO_CI_EVENT_NAME:"push",RO_CI_REF:"refs/heads/published",RO_CI_DEFAULT_BRANCH:"main",RO_CI_GAME_CHANGED:"true"},
    });
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(output,"utf8"),"full_tests=false\ndeploy=true\n");
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test("the workflow environment enables fast mode only for an explicit manual request",()=>{
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-fast-"));
  try{
    for(const [eventName,input,fullTests] of [["workflow_dispatch","true",false],["workflow_dispatch","false",true],["push","true",true]]){
      const output=join(directory,`${eventName}-${input}`);
      const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/ci-policy.mjs",import.meta.url))],{
        encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RO_CI_REPOSITORY:UPSTREAM_REPOSITORY,RO_CI_EVENT_NAME:eventName,RO_CI_REF:"refs/heads/main",RO_CI_DEFAULT_BRANCH:"main",RO_CI_GAME_CHANGED:"true",RO_CI_SKIP_FULL_TESTS:input},
      });
      assert.equal(result.status,0,result.stderr);
      assert.equal(readFileSync(output,"utf8"),`full_tests=${fullTests}\ndeploy=${eventName==="workflow_dispatch"}\n`);
    }
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test("the runner blocks both full tests and publication when the content gate reports unchanged",()=>{
  const directory=mkdtempSync(join(tmpdir(),"ro-ci-unchanged-"));
  try{
    const output=join(directory,"outputs");
    const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/ci-policy.mjs",import.meta.url))],{
      encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RO_CI_REPOSITORY:UPSTREAM_REPOSITORY,RO_CI_EVENT_NAME:"push",RO_CI_REF:"refs/heads/main",RO_CI_GAME_CHANGED:"false"},
    });
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(output,"utf8"),"full_tests=false\ndeploy=false\n");
  }finally{rmSync(directory,{recursive:true,force:true});}
});
