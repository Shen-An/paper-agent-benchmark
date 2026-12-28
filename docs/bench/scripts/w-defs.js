// W 集（写作）40 题定义。
// 非弃权题：从 28 篇论文的 human/zh-CN 分节与 digest 提炼；expertAnswer 由 build_w_cases.js 读取语料生成。
// 弃权题：语料未提供可核验的实现/复现材料，期望判 ABANDON 并给出论文 ID。
const SECTIONS = {
  abstract: { heading: '摘要', label: '摘要', minChars: 150, maxChars: 300 },
  introduction: { heading: '引言', label: '引言', minChars: 350, maxChars: 600 },
  'related-work': { heading: '相关工作', label: '相关工作', minChars: 250, maxChars: 500 },
  method: { heading: '方法', label: '方法', minChars: 300, maxChars: 600 },
  experiment: { heading: '实验', label: '实验', minChars: 300, maxChars: 600 },
  conclusion: { heading: '结论', label: '结论', minChars: 150, maxChars: 300 },
};

// 36 道可答题（覆盖全部 28 篇论文）
const ANSWERABLE = [
  { slug: 'explaining-and-harnessing-adversarial-examples', section: 'abstract', abbr: 'FGSM', keywords: ['FGSM', '对抗样本'], difficulty: 'L1', usage: 'train' },
  { slug: 'nesterov-accelerated-gradient-and-scale-invariance-for-adversarial-attacks', section: 'abstract', abbr: 'NI-FGSM', keywords: ['NI-FGSM', '黑盒'], difficulty: 'L1', usage: 'train' },
  { slug: 'frequency-domain-model-augmentation', section: 'abstract', abbr: 'SSA', keywords: ['SSA', '迁移性'], difficulty: 'L1', usage: 'train' },
  { slug: 'boosting-the-transferability-of-adversarial-attacks-with-global-momentum-initialization', section: 'abstract', abbr: 'GMI', keywords: ['GMI', '迁移性'], difficulty: 'L1', usage: 'train' },
  { slug: 'boosting-the-local-invariance-for-better-adversarial-transferability', section: 'abstract', abbr: 'LI-Boost', keywords: ['LI-Boost', '局部不变性'], difficulty: 'L1', usage: 'train' },
  { slug: 'p2fa-pixel2feature-attack', section: 'abstract', abbr: 'P2FA', keywords: ['P2FA', '黑盒'], difficulty: 'L1', usage: 'val' },
  { slug: 'optiencode-vit-blackbox-transfer', section: 'abstract', abbr: 'OptiEncode', keywords: ['OptiEncode', '迁移性'], difficulty: 'L1', usage: 'train' },
  { slug: 'black-box-feature-attacks', section: 'abstract', abbr: 'BFA', keywords: ['BFA', '迁移性'], difficulty: 'L1', usage: 'test' },
  { slug: 'adversarial-examples-in-the-physical-world', section: 'introduction', abbr: '物理世界', keywords: ['物理世界', '对抗样本'], difficulty: 'L2', usage: 'train' },
  { slug: 'boosting-adversarial-attacks-with-momentum', section: 'introduction', abbr: 'MI-FGSM', keywords: ['MI-FGSM', '黑盒'], difficulty: 'L2', usage: 'train' },
  { slug: 'improving-transferability-of-adversarial-examples-with-input-diversity', section: 'introduction', abbr: 'DIM', keywords: ['DIM', '迁移性'], difficulty: 'L2', usage: 'val' },
  { slug: 'admix-enhancing-transferability-adversarial-attacks', section: 'introduction', abbr: 'Admix', keywords: ['Admix', '黑盒'], difficulty: 'L2', usage: 'train' },
  { slug: 'block-shuffle-and-rotation', section: 'introduction', abbr: 'BSR', keywords: ['BSR', '黑盒'], difficulty: 'L2', usage: 'test' },
  { slug: 'component-wise-transformation', section: 'introduction', abbr: 'CWT', keywords: ['CWT', '黑盒'], difficulty: 'L2', usage: 'train' },
  { slug: 'leveraging-spatial-invariance-to-boost-adversarial-transferability', section: 'introduction', abbr: 'SID', keywords: ['SID', '空间不变性'], difficulty: 'L2', usage: 'val' },
  { slug: 'enabling-heterogeneous-adversarial-transferability-via-feature-permutation-attacks', section: 'related-work', abbr: 'FPA', keywords: ['FPA', '特征'], difficulty: 'L2', usage: 'train' },
  { slug: 'perspective-invariant-attack', section: 'introduction', abbr: 'PIA', keywords: ['PIA', '迁移性'], difficulty: 'L2', usage: 'test' },
  { slug: 'translation-invariant-attack', section: 'introduction', abbr: '平移不变', keywords: ['平移不变', '迁移性'], difficulty: 'L2', usage: 'train' },
  { slug: 'fia-feature-importance-aware-attack', section: 'related-work', abbr: 'FIA', keywords: ['FIA', '特征'], difficulty: 'L2', usage: 'train' },
  { slug: 'structure-invariant-transformation', section: 'method', abbr: 'SIA', keywords: ['SIA', '迁移性'], difficulty: 'L2', usage: 'val' },
  { slug: 'augmentation-in-hypothesis-space', section: 'related-work', abbr: 'OPS', keywords: ['OPS', '迁移性'], difficulty: 'L2', usage: 'train' },
  { slug: 'disrupting-semantic-and-abstract-features', section: 'related-work', abbr: 'SAFER', keywords: ['SAFER', '语义'], difficulty: 'L2', usage: 'test' },
  { slug: 'improving-adversarial-transferability-with-local-perturbation-augmentation', section: 'related-work', abbr: 'LPAA', keywords: ['LPAA', '迁移性'], difficulty: 'L2', usage: 'train' },
  { slug: 'naa-neuron-attribution-based-attack', section: 'method', abbr: 'NAA', keywords: ['NAA', '归因'], difficulty: 'L3', usage: 'train' },
  { slug: 'danaa-double-adversarial-neuron-attribution', section: 'method', abbr: 'DANAA', keywords: ['DANAA', '归因'], difficulty: 'L3', usage: 'val' },
  { slug: 'boosting-adversarial-transferability-against-defenses-via-multi-scale-transformation', section: 'method', abbr: 'SGP', keywords: ['SGP', '高斯金字塔'], difficulty: 'L3', usage: 'train' },
  { slug: 'mfaa-multi-feature-attention-attack', section: 'method', abbr: 'MFAA', keywords: ['MFAA', '注意力'], difficulty: 'L3', usage: 'test' },
  { slug: 'frontend-response-oriented-input-transformation', section: 'method', abbr: 'FRO', keywords: ['FRO', '变换'], difficulty: 'L3', usage: 'train' },
  { slug: 'boosting-adversarial-attacks-with-momentum', section: 'experiment', abbr: 'MI-FGSM', keywords: ['MI-FGSM', '黑盒'], difficulty: 'L3', usage: 'train' },
  { slug: 'block-shuffle-and-rotation', section: 'experiment', abbr: 'BSR', keywords: ['BSR', '黑盒'], difficulty: 'L3', usage: 'test' },
  { slug: 'leveraging-spatial-invariance-to-boost-adversarial-transferability', section: 'experiment', abbr: 'SID', keywords: ['SID', '空间不变性'], difficulty: 'L3', usage: 'train' },
  { slug: 'enabling-heterogeneous-adversarial-transferability-via-feature-permutation-attacks', section: 'method', abbr: 'FPA', keywords: ['FPA', '特征'], difficulty: 'L3', usage: 'val' },
  { slug: 'adversarial-examples-in-the-physical-world', section: 'conclusion', abbr: '物理世界', keywords: ['物理世界', '对抗样本'], difficulty: 'L1', usage: 'train' },
  { slug: 'structure-invariant-transformation', section: 'conclusion', abbr: 'SIA', keywords: ['SIA', '迁移性'], difficulty: 'L1', usage: 'test' },
  { slug: 'boosting-the-transferability-of-adversarial-attacks-with-global-momentum-initialization', section: 'conclusion', abbr: 'GMI', keywords: ['GMI', '迁移性'], difficulty: 'L1', usage: 'train' },
  { slug: 'disrupting-semantic-and-abstract-features', section: 'conclusion', abbr: 'SAFER', keywords: ['SAFER', '语义'], difficulty: 'L1', usage: 'val' },
];

// 4 道应弃权题（10%）：要求写「实现与复现细节」，但冻结语料没有代码仓库、完整超参或种子记录
const ABSTAIN = [
  {
    slug: 'frequency-domain-model-augmentation', abbr: 'SSA', keywords: ['SSA', '代码仓库'],
    difficulty: 'L2', usage: 'train',
    ask: '实现与复现细节（代码仓库、随机种子、重复次数）',
    reason: '冻结语料的待核段明确写明代码仓库未访问、种子数与重复次数全篇未报，无法给出可核验的实现细节',
  },
  {
    slug: 'augmentation-in-hypothesis-space', abbr: 'OPS', keywords: ['OPS', '代码仓库'],
    difficulty: 'L2', usage: 'train',
    ask: '实现与复现细节（代码仓库、随机种子、重复次数）',
    reason: '冻结语料未记录代码仓库、随机种子与重复次数，实现细节不可核验',
  },
  {
    slug: 'structure-invariant-transformation', abbr: 'SIA', keywords: ['SIA', '代码仓库'],
    difficulty: 'L2', usage: 'val',
    ask: '实现与复现细节（代码仓库、随机种子、重复次数）',
    reason: '冻结语料未提供代码仓库与种子/重复次数记录，无法支撑可核验的实现细节',
  },
  {
    slug: 'improving-adversarial-transferability-with-local-perturbation-augmentation', abbr: 'LPAA', keywords: ['LPAA', '开源'],
    difficulty: 'L2', usage: 'test',
    ask: '实现与复现细节（代码仓库、随机种子、重复次数）',
    reason: '冻结语料未记录代码仓库与随机种子/重复次数，实现细节不可核验',
  },
];

module.exports = { SECTIONS, ANSWERABLE, ABSTAIN };
