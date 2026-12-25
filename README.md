# TAPD 缺陷助手

从 VS Code 活动栏选择 TAPD 项目，查看开放缺陷，点击编号复制缺陷短 ID，或打开缺陷详情进行编辑、接受和流转。适用于 VS Code 桌面版 1.96 及以上版本和 TAPD 公有云。

![在 VS Code 中打开缺陷列表和详情，图中使用模拟项目数据](docs/preview.png)

## 首次绑定

1. 在 VS Code 扩展视图中搜索 `@id:codetin.tapd-bugs`，安装 [TAPD 缺陷助手](https://marketplace.visualstudio.com/items?itemName=codetin.tapd-bugs)。离线安装时，可从 [GitHub Releases](https://github.com/codetin/Tapd_VSCode/releases/latest) 下载 VSIX，在扩展视图右上角「…」中选择「从 VSIX 安装」。
2. 登录 [TAPD 个人访问令牌页](https://www.tapd.cn/personal_settings/index?tab=personal_token)，点击「创建个人访问令牌」。按企业可用权限授权本人信息、参与项目、缺陷及工作流读取，以及需要的缺陷创建和更新操作。若没有入口，请向企业管理员确认个人令牌及 API 是否可用。
3. 点击左侧带对勾的虫形图标，选择「绑定 TAPD 账号」，在 VS Code 的密码输入框粘贴令牌。插件直接访问 `https://api.tapd.cn`，无需创建网页应用或云应用，无需启动本地服务。
4. 插件尝试自动读取账号昵称和企业信息。如果出现补充信息提示，请填本人在项目中的成员昵称 `nick` 或公司 ID `company_id`。公司 ID 和项目 ID 是不同字段。
5. 选择项目即可查看开放缺陷。点击左上方返回箭头切换项目。项目、缺陷的可见性和可执行的操作受 TAPD 授权约束。

令牌和账号标识保存在 VS Code [SecretStorage](https://code.visualstudio.com/api/references/vscode-api#SecretStorage) 中。令牌只由扩展宿主用于 API 鉴权，不写入工作区文件或 Webview。侧栏底部的退出按钮可解除本机绑定。如要撤销令牌，请同时到 TAPD 的个人访问令牌页操作。

## 使用

| 操作 | 入口与行为 |
| --- | --- |
| 浏览 | 自动按每页 200 条向 TAPD 请求，排除项目工作流的所有结束状态。长列表分批显示，点击底部「显示更多」继续查看。读取中或加载出错时，当前数量可能仅代表部分结果。 |
| 查找 | 按标题、完整或部分 ID、处理人、创建人或模块搜索。选择状态，或点「我的」只看分给本人的缺陷。 |
| 复制 ID | 点击列表或详情上方的蓝色编号，或在新建成功后点击「复制 ID」。显示和复制的都是 TAPD 短 ID，例如 `1000935`。 |
| 查看 | 点击标题展开详情。右上角的外链按钮打开 TAPD 原页。 |
| 详细描述 | 新建、编辑和流转时默认使用可视化编辑器。可直接在图片和附件之间输入文字，选中文字后使用工具栏加粗、斜体、下划线、删除线、列表或清除格式。点击「HTML 源码」可查看或修改原文。 |
| 评论 | 在缺陷详情下方点击「添加评论」，或点击本人评论右侧的「编辑」修改原文。两者都支持粘贴截图、选择图片和普通附件。点击「保存修改」后会返回原评论。 |
| 图片 | 详情和编辑器都在正文中显示图片。点击图片放大，在「原始尺寸」与「适应窗口」之间切换，按 Esc 关闭。点击「打开原图」可用浏览器打开图片链接。 |
| 粘贴截图 | 在「详细描述」中，将光标放在要插图的位置，按 Cmd+V 或 Ctrl+V。可粘贴多张 PNG、JPEG、GIF 或 BMP 图片，单张不超过 12 MB。 |
| 粘贴文件 | 在文件管理器中复制文件后粘贴，也可点击工具栏的「插入文件」。可同时插入截图和普通文件，点击图片或附件旁的 × 可从正文移除。单个普通文件须小于 250 MB，实际可上传大小和类型以 TAPD 项目限制为准。 |
| 下载附件 | 在详情、评论或编辑器里点击附件链接，在 VS Code 的保存窗口选择位置。默认文件名与上传时一致，例如 `save.db`。若无法通过[附件下载接口](https://open.tapd.cn/document/api-doc/API文档/api_reference/attachment/get_one_attachment.html)取得临时链接，插件会打开 TAPD 附件页，浏览器可能使用服务器文件名。 |
| 新建 | 点击「新建」并填写标题及项目必填项。启用默认模板值和必填校验。创建成功后可直接复制 ID。 |
| 编辑、转交 | 悬停列表项点击铅笔或转交图标，或在详情中点击「编辑」和「转交」。转交处理会保留当前状态，只更换处理人，可将缺陷交给任意成员继续处理。 |
| 选择成员 | 在新建、编辑、转交、流转等表单中，点击处理人、审核人、抄送人等输入框展开组织名单。输入第一个字即可按姓名或昵称过滤，点击候选人或按 ↑ ↓ 和 Enter 选中，按 Esc 收起。选中后填入 TAPD 昵称。多人字段可输入分号继续选人。 |
| 接受 | 点击对勾，核对目标状态及附加字段，确认后将处理人设为当前账号。优先匹配 `in_progress` 或常见中文接受状态。无法识别自定义接受状态时，请使用「流转」手动选择。 |
| 流转 | 点击双箭头选择目标状态。包括「已完成」在内的所有目标都可以编辑详细描述。切换目标保留描述草稿，确认流转时一起保存状态和修改后的描述。选中「已解决」时，处理人默认填入缺陷创建人，仍可手动改派。缺少创建人时沿用工作流默认值或原处理人。提交时请求 TAPD 校验路径、条件、必填字段和操作权限。流转到结束状态后，缺陷会从开放列表移除。若只需要换人并继续处理，请使用「转交处理」。 |
| 刷新 | 点击侧栏标题右侧的刷新图标可手动刷新列表。编辑、接受、转交或流转成功后，原标签页会自动显示最新详情，侧栏同步刷新。即使缺陷已从开放列表移除，详情仍可查看。 |

命令面板中输入 `TAPD` 可找到绑定、解除绑定、查看项目、刷新和新建缺陷。

## 注意事项

- 未改动描述时保留原始 HTML。可视化编辑支持常见文字格式、列表、表格、图片和附件，修改正文时会过滤脚本和不支持的标签及样式。需要保留特殊排版时，可在修改前切换到「HTML 源码」直接编辑。
- 粘贴后图片会显示在光标位置，源码中以临时标记表示。点击保存前，图片仅保留在当前编辑页。保存时插件先将图片上传到当前 TAPD 项目，再用返回的图片路径替换标记并保存完整描述。上传失败会保留当前表单，便于重试。如果图片已上传但缺陷保存失败，项目中可能保留未引用的图片。
- 普通附件会关联到当前缺陷。为避免不同版本的同名文件冲突，插件给每次上传生成唯一文件名并保留扩展名。TAPD 的附件列表可能显示该存储名，正文和评论中的链接保留原名。
- 上传已受理但缺少附件信息时，插件会按项目、缺陷和唯一文件名[回查附件](https://open.tapd.cn/document/api-doc/API文档/api_reference/attachment/get_attachments.html)。若显示「已受理，待确认」，请检查附件读取权限并在当前页面重试。对同一文件，插件只重查附件，不会再次上传。「已上传」表示已确认附件，仍需成功保存正文或评论才能看到链接。
- 新建时先创建缺陷以取得 ID，再上传普通附件并回填描述。若后续步骤失败，请在当前页面点击「重试附件」继续，避免重复创建缺陷。关闭页面会丢失待上传的本地文件，已创建的缺陷仍会保留。若上传结果未知，请先在 TAPD 中核对。
- 当前版本支持单个个人令牌。项目清单通过[用户参与的项目](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/user_participant_projects.html)获取，过滤企业目录。管理员可能看到其管理范围内的项目。
- 编辑评论需要本人信息、评论读取和更新权限。插件用[当前用户](https://open.tapd.cn/document/api-doc/API文档/api_reference/user/get_users_info.html)的唯一英文 ID `nick` 匹配[评论](https://open.tapd.cn/document/api-doc/API文档/api_reference/comment/get_comments.html)的原作者 `author`。仅手填昵称且令牌无法确认身份时，不显示「编辑」。[保存修改](https://open.tapd.cn/document/api-doc/API文档/api_reference/comment/update_comment.html)前会重新核对作者和内容，若原文已变化，请复制草稿后重新打开缺陷。
- 选择人员时，插件用当前项目所属公司的 ID 请求 [TAPD 成员名单](https://open.tapd.cn/document/api-doc/API文档/api_reference/workspace/users.html)，仅查询昵称和姓名，在内存中缓存 5 分钟。若令牌无法读取组织名单，下拉框会提示并改用项目成员。若两者均不可用，仍可手动填写昵称。能否指派给某位成员由 TAPD 的项目和工作流权限决定。
- 同项目图片通过 [TAPD 图片接口](https://open.tapd.cn/document/api-doc/API文档/api_reference/attachment/get_image.html)获取临时链接，需要图片读取权限。单张预览上限为 12 MB。预览失败可重试或打开原图。打开原图时会重新申请链接，申请失败则尝试用原地址访问，可能需要登录 TAPD。第三方 HTTPS 图片仅在点击后打开。未插入描述的独立附件请在 TAPD 原页查看。
- 插件依据[工作流结束状态](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_last_steps.html)判断开放范围。若读取失败，请检查相关权限，避免将已关闭的缺陷误算为开放。
- 流转表单从[工作流细则](https://open.tapd.cn/document/api-doc/API文档/api_reference/workflow/get_workflow_all_transitions.html)读取可选路径及附加字段，最终由[更新缺陷接口](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/update_bug.html)校验。复杂联动字段、附件和关联对象可能需要在 TAPD 原页完成。
- 提交更新前会复查状态和最后修改时间。若有冲突，请先保留输入内容，再刷新并重新打开。若网络中断导致提交结果未知，先刷新确认，以免重复创建。
- 若提示缺陷已保存但刷新详情失败，点击「重新加载」只会重新读取，不会重复提交。
- 真实项目的访问和变更均使用绑定令牌的权限。请勿把令牌填入项目配置、代码或问题反馈。

## 开发与打包

插件没有运行时第三方依赖。打开此目录按 F5 可启动扩展开发宿主。执行 `npm test` 运行离线测试。已安装 `@vscode/vsce` 的环境中执行 `npm run package` 生成 VSIX，或使用 `bunx --package @vscode/vsce vsce package --no-dependencies`。

参考 [TAPD 开放平台](https://open.tapd.cn/)、[腾讯云个人令牌接入说明](https://cloud.tencent.com/developer/mcp/server/11474)、[查询缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/get_bugs.html)和[创建缺陷](https://open.tapd.cn/document/api-doc/API文档/api_reference/bug/add_bug.html)。本插件为独立开发的 TAPD 客户端。
