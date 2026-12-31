// I-T 轨目标论文的机制库：机制描述 + 同义表达 + 禁名令词表。
// 机制描述只用机制语言，不写论文名/方法缩写/arXiv 编号；禁名令由 forbiddenNames 单独列出。
const PAPERS = {
  'admix-enhancing-transferability-adversarial-attacks': {
    year: 2021, direction: 'input-transformation-based',
    abbr: 'Admix', titles: ['Admix: Enhancing the Transferability of Adversarial Attacks'], arxiv: '2102.00436',
    mechs: [
      ['把原图与来自其他类别的采样图按主从比例混合，标签仍用原图，在混合图上计算梯度', ['主从混合', '按主次比例混合不同类别图像', '混合图标签沿用原图']],
      ['通过同时改变混合比例和采样类别，获得更多样的梯度估计点', ['多个比例与多个类别联合采样', '扩大梯度估计点的多样性']],
      ['动量与更新规则保持不变，只改变梯度在什么输入上计算', ['不改优化器', '只改输入侧', '沿用动量更新']],
    ],
  },
  'fia-feature-importance-aware-attack': {
    year: 2021, direction: 'advanced-objective',
    abbr: 'FIA', titles: ['Feature Importance-aware Attack', 'Feature Importance-aware Transferable Adversarial Attacks'], arxiv: '2107.13795',
    mechs: [
      ['用随机像素丢弃的多个掩码副本在中间层求梯度，取平均并归一化，得到逐位置的特征权重图', ['随机丢弃后聚合梯度当特征权重', '多个掩码的梯度均值归一化', '中间层逐位置权重图']],
      ['用该权重图给中间层特征加权来构造目标函数，最小化它以压低正权重特征、抬高负权重特征', ['加权中间层特征构造损失', '压低高权重特征抬高低权重特征', '改目标函数而非输入']],
      ['优化器与裁剪沿用标准动量迭代，只改变优化的目标，不改变更新规则', ['沿用动量更新', '不改优化器', '只换优化目标']],
    ],
  },
  'frequency-domain-model-augmentation': {
    year: 2022, direction: 'input-transformation-based',
    abbr: 'SSA', titles: ['Frequency Domain Model Augmentation for Adversarial Attack'], arxiv: '2207.05382',
    mechs: [
      ['把输入整图做频域变换，在频谱上加随机噪声并乘随机增益，再反变换回像素域求梯度', ['频域加噪乘掩码', '频谱扰动后反变换', '整图频域随机增广']],
      ['整图做频域变换而不是分块变换，让频谱扰动覆盖全局', ['不切块', '整图频谱', '全局频域表示']],
      ['更新规则保持不变，每步对多个频域变换副本求平均梯度', ['只换梯度估计点', '沿用动量更新', '多副本平均']],
    ],
  },
  'naa-neuron-attribution-based-attack': {
    year: 2022, direction: 'advanced-objective',
    abbr: 'NAA', titles: ['Improving Adversarial Transferability via Neuron Attribution-based Attacks'], arxiv: '2204.00008',
    mechs: [
      ['把目标层每个神经元的归因量按极性与量级拆开，用正负分开加权的归因目标替代单一类别特征目标', ['神经元归因加权', '正负归因分别加权', '逐神经元拆分归因']],
      ['用随机像素丢弃的多个掩码副本在中间层求梯度均值来近似神经元归因，避免逐神经元路径积分', ['随机丢弃估计归因', '掩码梯度均值', '近似神经元重要性']],
      ['归因取中间层特征，优化器与裁剪沿用动量迭代，只改变被优化的目标', ['改目标不改优化器', '沿用动量更新', '中间层归因目标']],
    ],
  },
  'block-shuffle-and-rotation': {
    year: 2023, direction: 'input-transformation-based',
    abbr: 'BSR', titles: ['Boosting Adversarial Transferability by Block Shuffle and Rotation'], arxiv: '2308.10299',
    mechs: [
      ['把图像切成块后随机重排、再对每块独立旋转，用块级结构扰乱来扩展梯度估计点', ['切块打乱', '逐块旋转', '块级置换与旋转']],
      ['每步对多个块级变换副本求平均梯度，再按动量迭代更新', ['多副本梯度平均', '块级变换采样', '动量更新不变']],
    ],
  },
  'structure-invariant-transformation': {
    year: 2023, direction: 'input-transformation-based',
    abbr: 'SIA', titles: ['Structure Invariant Transformation for better Adversarial Transferability'], arxiv: '2309.14700',
    mechs: [
      ['把图像随机切成小块，每块独立从多种变换里抽一种，用块级局部变换制造多样性而不破坏整体结构', ['块级独立变换', '局部化多样性', '结构保持的块变换']],
      ['每步对多个变换副本求平均梯度，更新规则沿用动量迭代', ['多副本平均梯度', '只换梯度估计点', '动量更新不变']],
    ],
  },
  'danaa-double-adversarial-neuron-attribution': {
    year: 2023, direction: 'advanced-objective',
    abbr: 'DANAA', titles: ['DANAA: Towards transferable attacks with double adversarial neuron attribution'], arxiv: '2310.10427',
    mechs: [
      ['沿模型抵抗攻击的非线性路径积分来构造神经元归因，而不是沿从黑图到原图的直线做归因', ['非线性路径归因', '沿攻击轨迹积分', '用带噪声的更新路径做归因']],
      ['把归因量直接作为优化目标，用动量累积其归一化梯度来更新扰动', ['归因当损失', '归因目标加动量', '直接优化归因量']],
    ],
  },
  'boosting-the-transferability-of-adversarial-attacks-with-global-momentum-initialization': {
    year: 2024, direction: 'gradient-based',
    abbr: 'GMI', titles: ['Boosting the transferability of adversarial attacks with global momentum initialization'], doi: '10.1016/j.eswa.2024.124757',
    mechs: [
      ['把动量起点从零改成预热阶段累积出的全局动量，正式攻击从非零历史状态开始', ['预热动量初始化', '非零初始动量', '先跑预热再正式攻击']],
      ['预热阶段用放大若干倍的步长探索，再把该动量交给常规步长的正式攻击', ['放大步长预热', '大步探索与小步精修分离', '预热阶段步长放大']],
      ['只改历史状态，损失、投影与步长规则不变', ['只改动量起点', '更新规则不变', '不动损失与投影']],
    ],
  },
  'component-wise-transformation': {
    year: 2025, direction: 'input-transformation-based',
    abbr: 'CWT', titles: ['Enhancing Adversarial Transferability via Component-Wise Transformation'], arxiv: '2501.11901',
    mechs: [
      ['把图像切成不重叠块，每块先按随机因子缩小再用同一因子放大并裁回原尺寸，改变注意力分布', ['块内先缩后放', '双线性插值缩放块', '缩放再放大回原尺寸']],
      ['只从块里随机抽一部分做小角度旋转，其余块不动，减少填充造成的信息损失', ['选择性旋转', '部分块小角度旋转', '限制旋转块数']],
      ['每步对多个变换副本求平均梯度，更新规则不变', ['多副本平均', '只换梯度估计点', '动量更新不变']],
    ],
  },
  'augmentation-in-hypothesis-space': {
    year: 2025, direction: 'input-transformation-based',
    abbr: 'OPS', titles: ['Boosting Adversarial Transferability through Augmentation in Hypothesis Space'],
    mechs: [
      ['不再枚举单一输入变换，而是在代理模型的假设空间邻域里采样：把已有变换算子做多阶复合，并在不同半径的扰动球内分层取样，对邻域梯度求平均', ['对代理的邻居求期望', '算子复合加分层扰动采样', '在假设空间里做模型增广']],
      ['每阶算子复合抽同样多的样本、每个半径的扰动球各抽若干，保证近邻与远邻都覆盖', ['按阶均衡采样', '按半径分层采样', '近邻远邻都覆盖']],
      ['更新规则不变，只把梯度估计点从原图换成邻域内的多个点', ['只换梯度估计点', '沿用动量更新', '不动优化器']],
    ],
  },
  'boosting-adversarial-transferability-against-defenses-via-multi-scale-transformation': {
    year: 2025, direction: 'input-transformation-based',
    abbr: 'SGP', titles: ['Boosting Adversarial Transferability Against Defenses via Multi-Scale Transformation'],
    mechs: [
      ['用高斯金字塔逐层平滑并下采样，每层同时给出等比、只缩高、只缩宽三种分辨率样本', ['高斯金字塔分层', '三种下采样方向', '非等比缩放样本']],
      ['把各层样本缩放回原尺寸后求平均梯度，再按动量迭代更新', ['多尺度样本平均梯度', '各层样本回原尺寸', '动量更新不变']],
    ],
  },
  'boosting-the-local-invariance-for-better-adversarial-transferability': {
    year: 2025, direction: 'input-transformation-based',
    abbr: 'LI-Boost', titles: ['Boosting the Local Invariance for Better Adversarial Transferability'], arxiv: '2503.06140',
    mechs: [
      ['对当前扰动做随机平移并取平移后损失的期望，用蒙特卡洛采样估计梯度，让扰动对位置变化不敏感', ['随机平移期望损失', '平移采样平均梯度', '位置扰动平均']],
      ['平移采样按对数分布加权，小位移权重高于大位移', ['对数分布采样', '小位移高权重', '位移分布加权']],
      ['更新骨架仍为动量加符号更新，作为插件叠加在现有攻击上', ['动量符号更新不变', '可插拔目标', '只换优化目标']],
    ],
  },
  'leveraging-spatial-invariance-to-boost-adversarial-transferability': {
    year: 2025, direction: 'input-transformation-based',
    abbr: 'SID', titles: ['Leveraging Spatial Invariance to Boost Adversarial Transferability'],
    mechs: [
      ['不靠单一变换，而是同时施加尺度递减缩放、随机位置扰动与局部块融合，让梯度对空间位置变化不敏感', ['空间不变性', '多变换叠加对位置不敏感', '尺度缩放加随机裁剪加块融合']],
      ['每步对多个变换副本求平均梯度，再按动量迭代更新', ['多副本平均梯度', '多变换采样', '动量更新不变']],
    ],
  },
  'disrupting-semantic-and-abstract-features': {
    year: 2025, direction: 'advanced-objective',
    abbr: 'SAFER', titles: ['Disrupting Semantic and Abstract Features for Better Adversarial Transferability'], arxiv: '2507.16052',
    mechs: [
      ['先把图像切块并以一定概率替换成其他类别图像的块，破坏语义内容', ['块混合', '异类块替换', '块级语义破坏']],
      ['再对频谱做随机旋转并与原谱相加，混合语义与抽象特征后估计特征权重矩阵', ['频谱自混合', '频域随机旋转相加', '语义与抽象特征混合']],
      ['用该权重矩阵构造加权特征目标，优化器沿用动量迭代', ['特征权重加权目标', '沿用动量更新', '只换目标函数']],
    ],
  },
  'mfaa-multi-feature-attention-attack': {
    year: 2025, direction: 'advanced-objective',
    abbr: 'MFAA', titles: ['Enhancing the Transferability of Adversarial Attacks via Multi-Feature Attention'],
    mechs: [
      ['把更深层的梯度递归并入当前层导引图，构造保留正负号的集成注意力作为优化目标', ['层聚合梯度', '跨层递归的导引图', '保留符号的集成注意力目标']],
      ['递归从最后一层卷积算到目标层，逐层聚合梯度后再做动量更新', ['从深层向浅层递归', '逐层梯度聚合', '动量更新不变']],
    ],
  },
  'p2fa-pixel2feature-attack': {
    year: 2025, direction: 'advanced-objective',
    abbr: 'P2FA', titles: ['Pixel2Feature Attack (P2FA): Rethinking the Perturbed Space to Enhance Adversarial Transferability'],
    mechs: [
      ['把优化变量从像素图换成中间层特征图，直接在特征空间做多步扰动', ['优化特征空间', '换优化变量', '特征级多步扰动']],
      ['每步把扰动后的特征反演回像素得到下一步输入，并用动态更新的特征重要性加权', ['特征反演回像素', '动态特征重要性', '每步更新权重']],
    ],
  },
  'enabling-heterogeneous-adversarial-transferability-via-feature-permutation-attacks': {
    year: 2025, direction: 'gradient-based',
    abbr: 'FPA', titles: ['Enabling Heterogeneous Adversarial Transferability via Feature Permutation Attacks'],
    mechs: [
      ['在卷积前插入零参数的特征图置换层，在特征空间打乱通道或像素位置来改变梯度求值路径', ['特征置换层', '零参数置换', '特征空间打乱']],
      ['每步按概率决定是否置换并重采样置换矩阵，操作可微直接反传', ['每步重采样置换', '按概率触发置换', '可微置换']],
    ],
  },
  'frontend-response-oriented-input-transformation': {
    year: 2026, direction: 'input-transformation-based',
    abbr: 'FRO', titles: ['Frontend Response-Oriented Input Transformation for Transferable Adversarial Attacks'], arxiv: '2511.17688',
    mechs: [
      ['分块拉伸收缩算子：按采样分段点切块并重新分配长度再插值，改变局部尺度与纹理密度', ['分块拉伸收缩', '局部尺度重分配', '分段重采样']],
      ['全局透视投影算子：由共享几何参数生成四个角点并解单应做反向变换，保持形变全局相干', ['全局透视形变', '共享参数生成角点', '单应变换反向采样']],
      ['两个算子串联后每步抽多个视图求平均梯度，更新规则不变', ['两算子串联', '多视图平均梯度', '动量更新不变']],
    ],
  },
  'optiencode-vit-blackbox-transfer': {
    year: 2026, direction: 'input-transformation-based',
    abbr: 'OptiEncode', titles: ['基于 ViT 的高迁移性黑盒对抗样本生成'],
    mechs: [
      ['用代理模型的类激活图取判别区，对非判别区像素衰减，把扰动集中在跨架构共享的关注区', ['类激活图掩码', '关注区集中扰动', '非判别区衰减']],
      ['再用边缘算子增强高频区，并只在前向丢弃非关键图像块，使反向梯度集中到关键区', ['边缘高频增强', '前向丢弃非关键块', '梯度集中关键区']],
    ],
  },
  'perspective-invariant-attack': {
    year: 2026, direction: 'input-transformation-based',
    abbr: 'PIA', titles: ['Perspective-Invariant Attack with Enhanced Transferability of Adversarial Examples'], arxiv: '2608.15115',
    mechs: [
      ['把透视变换的多个自由度按层级采样顶点，解单应做随机透视形变，自由度越高多样性越强', ['多自由度顶点采样', '透视形变采样', '高自由度透视']],
      ['每次迭代按类别分布混合不同自由度的变换，而不是固定单一自由度', ['多自由度混合', '按分布抽不同自由度', '混合变换池']],
      ['多个变换副本求平均梯度，更新规则不变', ['多副本平均梯度', '只换梯度估计点', '动量更新不变']],
    ],
  },
  'improving-adversarial-transferability-with-local-perturbation-augmentation': {
    year: 2026, direction: 'gradient-based',
    abbr: 'LPAA', titles: ['Improving Adversarial Transferability with Local Perturbation Augmentation'],
    mechs: [
      ['每步对当前扰动按二值掩码取子空间，在掩码放大后的扰动点上求梯度，再对多个独立掩码的梯度取平均', ['掩码取子空间', '局部扰动采样', '多掩码梯度平均']],
      ['把预热得到的动量方向投影成初始扰动作为首步方向先验，后续更新独立', ['动量方向当初始扰动', '首步方向先验', '投影初始化']],
    ],
  },
  'fpr-forward-propagation-refinement': {
    year: 2025, direction: 'model-related',
    abbr: 'FPR', titles: ['Improving Adversarial Transferability on Vision Transformers via Forward Propagation Refinement'], arxiv: '2503.15404',
    mechs: [
      ['在指定 transformer 块的注意力图上逐元素乘一个随机多样性矩阵后再做 softmax，只改前向的注意力计算', ['注意力图乘多样性矩阵', '注意力 logits 乘随机矩阵', '前向注意力图扰动']],
      ['对全部注意力与前馈块的输出 token 嵌入做时间维动量累积，把上一步的嵌入按衰减与尺度因子混入当前步', ['token 嵌入动量累积', '输出嵌入跨步平滑', '嵌入时间维动量']],
      ['两者只精修代理模型的前向中间量，损失、步长与符号更新沿用标准动量迭代', ['前向精修不改反向', '只改前向中间量', '沿用动量更新']],
    ],
  },
  'harnessing-computation-redundancy-vits': {
    year: 2025, direction: 'model-related',
    abbr: 'REINFORCE', titles: ['Harnessing the Computation Redundancy in ViTs to Boost Adversarial Transferability'], arxiv: '2504.10804',
    mechs: [
      ['在代理视觉 transformer 内部把注意力权重随机稀疏化、置换注意力头，并混入干净样本 token 或给前馈层加随机 dropout 子网，把架构冗余当作攻击面', ['注意力稀疏化', '注意力头置换', '干净 token 与随机子网']],
      ['用策略梯度在线为每一层选择施加哪些冗余操作，以最大化期望对抗损失来更新逐层采样矩阵', ['在线策略选择逐层操作', '策略梯度学采样矩阵', '按层选冗余操作']],
      ['外层仍是标准符号梯度更新与投影，目标函数不变，只改代理内部的前向计算', ['外层更新规则不变', '只改代理内部计算', '目标函数不变']],
    ],
  },
  'breaking-rigidity-in-adversarial-patch-attacks': {
    year: 2026, direction: 'advanced-objective',
    abbr: 'SmuDPatch', titles: ['Breaking Rigidity in Adversarial Patch Attacks'],
    mechs: [
      ['把补丁支撑从固定方形或圆形换成可变形平滑轮廓：用等角锚点的径向向量和向心样条生成闭合轮廓，再按固定面积归一化', ['可变形平滑补丁轮廓', '径向向量加样条轮廓', '面积归一化轮廓补丁']],
      ['用进化搜索优化轮廓形状，再固定形状对补丁纹理做梯度优化，目标是对随机仿射与多代理模型取期望的有目标交叉熵', ['进化搜索形状再优化纹理', '形状与纹理两阶段', '随机仿射期望目标']],
    ],
  },
  'frame-the-adversary-structure-aware-attack-methodology': {
    year: 2026, direction: 'advanced-objective',
    abbr: 'DGF-PGD', titles: ['Frame the adversary: a structure-aware attack methodology'], arxiv: '2609.31128',
    mechs: [
      ['把扰动约束从 ℓp 球换成由过完备离散 Gabor 帧几何定义的加权椭球，用帧的平均相干性构造权重矩阵', ['加权 Gabor 帧椭球约束', '用帧几何定义扰动范数', '空频局部化的椭球扰动集']],
      ['在该度量下取最速上升方向并做椭球投影，投影中的拉格朗日乘子用二分求解，按等体积匹配扰动预算', ['椭球度量下投影梯度上升', '二分求投影乘子', '等体积匹配扰动预算']],
    ],
  },
  'lamp-universal-adversarial-perturbations-multi-image': {
    year: 2026, direction: 'advanced-objective',
    abbr: 'LAMP', titles: ['LAMP: Learning Universal Adversarial Perturbations for Multi-Image Tasks via Pre-trained Models'], arxiv: '2601.21220',
    mechs: [
      ['在冻结的多模态大模型上联合优化多个通用扰动，损失由语言建模、隐状态余弦、注意力分布 Hausdorff 距离、跨图传染与索引注意力抑制五项加权组成', ['多模态五项损失学通用扰动', '冻结大模型上学通用扰动', '语言建模加隐状态加注意力联合损失']],
      ['用传染项抬高干净 token 对扰动图像 token 的注意力，让少量受扰图影响未受扰图；同时压低图像 token 对位置索引 token 的注意力', ['跨图注意力传染', '抑制位置索引注意力', '让扰动图影响干净图']],
    ],
  },
  'sadca-semantic-augmented-dynamic-contrastive-attack': {
    year: 2026, direction: 'advanced-objective',
    abbr: 'SADCA', titles: ['Towards Highly Transferable Vision-Language Attack via Semantic-Augmented Dynamic Contrastive Interaction'], arxiv: '2603.04839',
    mechs: [
      ['用配对的图文正样本与随机不配对的负样本构造对比损失，同时在图像端和文本端拉开与负样本的余弦相似度', ['图文对比损失', '正负样本对比交互', '拉开负样本文图相似度']],
      ['交替更新对抗图像与对抗文本，每轮用当前对抗文本与对抗图像重算对比损失，并叠加随机裁剪、旋转、翻转与文本拼接等语义增强视图', ['图文交替动态更新', '循环内语义增强视图', '对抗文本与图像交替优化']],
    ],
  },
  'learning-with-bilevel-minimax-optimization': {
    year: 2026, direction: 'gradient-based',
    abbr: 'BMAT', titles: ['Learning with Bilevel-Minimax Optimization for Efficient and Reliable Transfer Attacks'], arxiv: '2608.11815',
    mechs: [
      ['把迁移攻击写成双层极小极大问题：外层学初始扰动，内层同时更新扰动与代理模型的软权重做局部适配，再用隐函数定理近似超梯度', ['双层极小极大重述', '内层软权重适配代理', '隐函数超梯度近似']],
      ['外层学到的初始扰动作为种子热启动后续标准符号梯度迭代，内层软权重每步从预训练权重恢复、不跨批累积', ['学初始扰动热启动', '代理软权重每步恢复', '种子初始化加标准迭代']],
    ],
  },
};

function forbiddenOf(slug) {
  const p = PAPERS[slug];
  if (!p) throw new Error(`未知目标论文 ${slug}`);
  const names = [p.abbr, ...p.titles];
  if (p.arxiv) names.push(p.arxiv);
  if (p.doi) names.push(p.doi);
  return names;
}

function targetEntry(slug, role, maxMechs) {
  const p = PAPERS[slug];
  if (!p) throw new Error(`未知目标论文 ${slug}`);
  const mechs = p.mechs.slice(0, maxMechs || p.mechs.length);
  const synonyms = {};
  mechs.forEach(([, syn], i) => { synonyms[String(i + 1)] = syn; });
  return {
    slug,
    year: p.year,
    direction: p.direction,
    role,
    targetMechanisms: mechs.map(m => m[0]),
    synonyms,
  };
}

module.exports = { PAPERS, forbiddenOf, targetEntry };
