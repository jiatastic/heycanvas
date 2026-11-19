---
title: GitHub：新建私有仓库并保护 main 分支
author: heycanvas
start: https://github.com/new
---
目标：在 GitHub 上建一个私有的测试仓库，然后加一条规则：main 分支不能直接推送，必须通过 Pull Request 合并。很多团队给新人的入职文档里都有这一步。

1. 在「Repository name」里输入 heycanvas-test
2. 选「Private」
3. 打开「Add README」（新版界面是开关，旧版是勾选框）
4. 在「Add .gitignore」里选「Node」
5. 点页面底部的「Create repository」
6. 仓库建好后，点顶部标签栏里的「Settings」
7. 在左侧栏点「Rules」→「Rulesets」
8. 点「New ruleset」→「New branch ruleset」
9. 「Ruleset Name」输入 protect-main，「Enforcement status」选「Active」
10. 在「Targets」里点「Add target」→「Include default branch」
11. 在「Rules」里勾选「Require a pull request before merging」，确认「Block force pushes」也是勾上的
12. 点页面底部的「Create」

说明：
- 学员没登录 GitHub 时，让他自己登录，不要碰密码和两步验证。
- 学员已经有叫 heycanvas-test 的仓库的话，换个名字，比如 heycanvas-test-2。
- 免费账户的私有仓库可能会提示 Rulesets 不生效（需要付费套餐）。这时候告诉学员原因，教他改成公开仓库也可以，或者到此为止。
- GitHub 改版很频繁，按钮名字可能跟这里不一样。找最接近的那个，并告诉学员。
- 最后告诉学员：这是测试仓库，不需要了可以在 Settings 最下面的「Danger Zone」里删掉。删除要输入仓库名确认，这一步让学员自己做。
