// C 集题目定义（part 3）：v6 扩到 55 篇新增的 27 道 C1 定位题 + 4 道应弃权题。
// 由 scripts/gen_c6_new.js 从新增论文 digest 的「设定」表生成，build_c_cases.js 组装。
module.exports = [
  {
    "caseId": "C-0061",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "US-MM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「US-MM 的「代理模型」设定为「单个模型，六个源各跑一轮（Inc-v3 / VGG16 / Res50 / Dense121 / Inc-v4 / IncRes-v2）」，出自 §5.1。」\n引用定位：§5.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/boost-adversarial-transferability-uniform-scale-mix-mask/digest.md"
      ],
      "keywords": [
        "US-MM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "US-MM"
          ]
        }
      }
    ],
    "expert": "成立。US-MM 的「设定」表「代理模型」一行记录「单个模型，六个源各跑一轮（Inc-v3 / VGG16 / Res50 / Dense121 / Inc-v4 / IncRes-v2）」，定位列写 §5.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5.1。"
  },
  {
    "caseId": "C-0062",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "LPM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「LPM 的「代理模型」设定为「主实验单点 Inc-v3 / IRes-v2 / Res-152；集成攻击用 Inc-v3+IRes-v2+Res-101 logit 平均（各 1/3）作白盒」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/boosting-adversarial-transferability-with-learnable-patch-wise-masks/digest.md"
      ],
      "keywords": [
        "LPM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "LPM"
          ]
        }
      }
    ],
    "expert": "成立。LPM 的「设定」表「代理模型」一行记录「主实验单点 Inc-v3 / IRes-v2 / Res-152；集成攻击用 Inc-v3+IRes-v2+Res-101 logit 平均（各 1/3）作白盒」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0063",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "ATA 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「ATA 的「代理模型」设定为「ResNet V2、Inception V3、Inception V4、Inception-ResNet V2，单代理；另报四者概率平均的 Ensemble」，出自 §5.1。」\n引用定位：§5.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/boosting-transferability-via-attention/digest.md"
      ],
      "keywords": [
        "ATA",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "ATA"
          ]
        }
      }
    ],
    "expert": "成立。ATA 的「设定」表「代理模型」一行记录「ResNet V2、Inception V3、Inception V4、Inception-ResNet V2，单代理；另报四者概率平均的 Ensemble」，定位列写 §5.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5.1。"
  },
  {
    "caseId": "C-0064",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SmuDPatch 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SmuDPatch 的「代理模型」设定为「模型集成（ENS，攻击时已知）：ViT [12]、ResNet50 [16]、MobileNetV2 [40]；式 (11) 对三者损失求和（F=3）」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/breaking-rigidity-in-adversarial-patch-attacks/digest.md"
      ],
      "keywords": [
        "SmuDPatch",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SmuDPatch"
          ]
        }
      }
    ],
    "expert": "成立。SmuDPatch 的「设定」表「代理模型」一行记录「模型集成（ENS，攻击时已知）：ViT [12]、ResNet50 [16]、MobileNetV2 [40]；式 (11) 对三者损失求和（F=3）」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0065",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SMER 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SMER 的「代理模型」设定为「表 1/3：4 个正常训练 CNN（Inc-v3、IncRes-v2、Res-101、Inc-v4）；表 2：混合 4 模型（Res-18、Inc-v3、ViT-T、DeiT-T）；表 4：3–4 个模型的 Only CNNs / Only ViTs / Mix 三种集成」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/ensemble-based/papers/ensemble-diversity-smer/digest.md"
      ],
      "keywords": [
        "SMER",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SMER"
          ]
        }
      }
    ],
    "expert": "成立。SMER 的「设定」表「代理模型」一行记录「表 1/3：4 个正常训练 CNN（Inc-v3、IncRes-v2、Res-101、Inc-v4）；表 2：混合 4 模型（Res-18、Inc-v3、ViT-T、DeiT-T）；表 4：3–4 个模型的 Only CNNs / Only ViTs / Mix 三种集成」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0066",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "FMAA 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「FMAA 的「代理模型」设定为「单代理：Inc-v3、IncRes-v2、Res-v1-152、Vgg-16；另用 Res-v1-50、Res-v1-152、Vgg-16、Vgg-19 四模型集成」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/fmaa-feature-momentum-adversarial-attack/digest.md"
      ],
      "keywords": [
        "FMAA",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "FMAA"
          ]
        }
      }
    ],
    "expert": "成立。FMAA 的「设定」表「代理模型」一行记录「单代理：Inc-v3、IncRes-v2、Res-v1-152、Vgg-16；另用 Res-v1-50、Res-v1-152、Vgg-16、Vgg-19 四模型集成」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0067",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "Foolmix 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「Foolmix 的「代理模型」设定为「单模型：Inc-v3、ResNet-101 (RN101)、MobileNet-v3-large (MN-v3)、RegNet-y-32gf (RegN)；防御表另用四个代理等权平均 logits 的集成源」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/foolmix-dual-blending-and-direction-update-strategy/digest.md"
      ],
      "keywords": [
        "Foolmix",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "Foolmix"
          ]
        }
      }
    ],
    "expert": "成立。Foolmix 的「设定」表「代理模型」一行记录「单模型：Inc-v3、ResNet-101 (RN101)、MobileNet-v3-large (MN-v3)、RegNet-y-32gf (RegN)；防御表另用四个代理等权平均 logits 的集成源」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0068",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "FPR 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「FPR 的「代理模型」设定为「四个 ViT：ViT-B、CaiT-S、PiT-T、DeiT-B；索引集 I 与超参逐模型手工给定（ViT-B: I={0,1,4,9,11}, d=25, s=0.8, η=0.3）」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/model-related/papers/fpr-forward-propagation-refinement/digest.md"
      ],
      "keywords": [
        "FPR",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "FPR"
          ]
        }
      }
    ],
    "expert": "成立。FPR 的「设定」表「代理模型」一行记录「四个 ViT：ViT-B、CaiT-S、PiT-T、DeiT-B；索引集 I 与超参逐模型手工给定（ViT-B: I={0,1,4,9,11}, d=25, s=0.8, η=0.3）」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0069",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "DGF-PGD 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「DGF-PGD 的「代理模型」设定为「每数据集 16 个模型轮流作源：ImageNet 预训练 8 个（ResNet-50、DenseNet121、MobileNet-V2、EfficientNet-B0、GoogLeNet、MaxViT-T、MNASNet-1.0、RegNetY-8GF），RobustBench 8 个（Amini2…」，出自 §5.1。」\n引用定位：§5.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/frame-the-adversary-structure-aware-attack-methodology/digest.md"
      ],
      "keywords": [
        "DGF-PGD",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "DGF-PGD"
          ]
        }
      }
    ],
    "expert": "成立。DGF-PGD 的「设定」表「代理模型」一行记录「每数据集 16 个模型轮流作源：ImageNet 预训练 8 个（ResNet-50、DenseNet121、MobileNet-V2、EfficientNet-B0、GoogLeNet、MaxViT-T、MNASNet-1.0、RegNetY-8GF），RobustBench 8 个（Amini2…」，定位列写 §5.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5.1。"
  },
  {
    "caseId": "C-0070",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "Ghost Networks 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「Ghost Networks 的「代理模型」设定为「9 个 ImageNet 模型：6 个正常训练（Res-50、Res-101、Res-152、IncRes-v2、Inc-v3、Inc-v4）+ 3 个对抗训练（Inc-v3_ens3、Inc-v3_ens4、IncRes-v2_ens）。单模型攻击只攻 6 个正常模型，3 个对抗训练模型只作目标；…」，出自 §4。」\n引用定位：§4",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/ensemble-based/papers/ghost-networks/digest.md"
      ],
      "keywords": [
        "Ghost Networks",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "Ghost Networks"
          ]
        }
      }
    ],
    "expert": "成立。Ghost Networks 的「设定」表「代理模型」一行记录「9 个 ImageNet 模型：6 个正常训练（Res-50、Res-101、Res-152、IncRes-v2、Inc-v3、Inc-v4）+ 3 个对抗训练（Inc-v3_ens3、Inc-v3_ens4、IncRes-v2_ens）。单模型攻击只攻 6 个正常模型，3 个对抗训练模型只作目标；…」，定位列写 §4，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4。"
  },
  {
    "caseId": "C-0071",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "REINFORCE 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「REINFORCE 的「代理模型」设定为「ViT-B/16、PiT-B、Swin-T 三种，分别做主实验；均为 ViT 族」，出自 §5。」\n引用定位：§5",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/model-related/papers/harnessing-computation-redundancy-vits/digest.md"
      ],
      "keywords": [
        "REINFORCE",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "REINFORCE"
          ]
        }
      }
    ],
    "expert": "成立。REINFORCE 的「设定」表「代理模型」一行记录「ViT-B/16、PiT-B、Swin-T 三种，分别做主实验；均为 ViT 族」，定位列写 §5，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5。"
  },
  {
    "caseId": "C-0072",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "ILPD 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「ILPD 的「代理模型」设定为「ImageNet：ResNet-50；CIFAR-10：VGG-19（含 BN）；附录：ViT-B、DeiT-B、Swin-B、MLP Mixer-B」，出自 §5.1。」\n引用定位：§5.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/improving-adversarial-transferability-via-intermediate-level-perturbation-decay/digest.md"
      ],
      "keywords": [
        "ILPD",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "ILPD"
          ]
        }
      }
    ],
    "expert": "成立。ILPD 的「设定」表「代理模型」一行记录「ImageNet：ResNet-50；CIFAR-10：VGG-19（含 BN）；附录：ViT-B、DeiT-B、Swin-B、MLP Mixer-B」，定位列写 §5.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5.1。"
  },
  {
    "caseId": "C-0073",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "STM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「STM 的「代理模型」设定为「单代理：Inc-v3、Inc-v4、IncRes-v2、Res-101 轮换；集成：Inc-v3、Inc-v4、IncRes-v2 三个正常训练模型，logit 输出等权融合（各 1/3）」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/improving-transferability-of-adversarial-examples-with-arbitrary-style-transfer/digest.md"
      ],
      "keywords": [
        "STM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "STM"
          ]
        }
      }
    ],
    "expert": "成立。STM 的「设定」表「代理模型」一行记录「单代理：Inc-v3、Inc-v4、IncRes-v2、Res-101 轮换；集成：Inc-v3、Inc-v4、IncRes-v2 三个正常训练模型，logit 输出等权融合（各 1/3）」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0074",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "RDIM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「RDIM 的「代理模型」设定为「单模型：Inc-v3 / Inc-v4 / IncRes-v2 / Res-v2-152 逐个作源；集成实验：四者等权集成」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/improving-transferability-of-adversarial-examples-with-rdim-dem-rf/digest.md"
      ],
      "keywords": [
        "RDIM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "RDIM"
          ]
        }
      }
    ],
    "expert": "成立。RDIM 的「设定」表「代理模型」一行记录「单模型：Inc-v3 / Inc-v4 / IncRes-v2 / Res-v2-152 逐个作源；集成实验：四者等权集成」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0075",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "LAMP 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「LAMP 的「代理模型」设定为「Mantis-CLIP（图像编码器与语言模型冻结，只优化扰动 δ1、δ2）；只此一个代理」，出自 §5.1。」\n引用定位：§5.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/lamp-universal-adversarial-perturbations-multi-image/digest.md"
      ],
      "keywords": [
        "LAMP",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§5.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "LAMP"
          ]
        }
      }
    ],
    "expert": "成立。LAMP 的「设定」表「代理模型」一行记录「Mantis-CLIP（图像编码器与语言模型冻结，只优化扰动 δ1、δ2）；只此一个代理」，定位列写 §5.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §5.1。"
  },
  {
    "caseId": "C-0076",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "BMAT 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「BMAT 的「代理模型」设定为「分类：ResNet-50（主）/ Inc-v3（BMAT 的 pseudo-surrogate P、MBA 的集成成员）；分割：FCN / DLV3-R50 / Segformer 三种，pseudo-surrogate 用 GCNet」，出自 §4。」\n引用定位：§4",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/gradient-based/papers/learning-with-bilevel-minimax-optimization/digest.md"
      ],
      "keywords": [
        "BMAT",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "BMAT"
          ]
        }
      }
    ],
    "expert": "成立。BMAT 的「设定」表「代理模型」一行记录「分类：ResNet-50（主）/ Inc-v3（BMAT 的 pseudo-surrogate P、MBA 的集成成员）；分割：FCN / DLV3-R50 / Segformer 三种，pseudo-surrogate 用 GCNet」，定位列写 §4，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4。"
  },
  {
    "caseId": "C-0077",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "MUP 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「MUP 的「代理模型」设定为「Inc-v3、Inc-v4、DN121（均为公开预训练 CNN，权重来源与版本未报告）；掩码率按代理给定 r=15%、30%、25%」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/model-related/papers/mup-masking-unimportant-parameters-of-surrogate-model/digest.md"
      ],
      "keywords": [
        "MUP",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "MUP"
          ]
        }
      }
    ],
    "expert": "成立。MUP 的「设定」表「代理模型」一行记录「Inc-v3、Inc-v4、DN121（均为公开预训练 CNN，权重来源与版本未报告）；掩码率按代理给定 r=15%、30%、25%」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0078",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "PAM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「PAM 的「代理模型」设定为「Inc-v3 / Inc-v4 / IncRes-v2 / Res-v2（逐一作源）」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/path-augmented-method-pam/digest.md"
      ],
      "keywords": [
        "PAM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "PAM"
          ]
        }
      }
    ],
    "expert": "成立。PAM 的「设定」表「代理模型」一行记录「Inc-v3 / Inc-v4 / IncRes-v2 / Res-v2（逐一作源）」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0079",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "MuMoDIG 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「MuMoDIG 的「基线」设定为「IG 系：MIG；复合攻击：GRA、SSA、SIA；附录补 PAM、NAA；组合：SGM、PNAPO」，出自 表 7。」\n引用定位：表 7",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/gradient-based/papers/refining-integration-path-for-integrated-gradient-attacks/digest.md"
      ],
      "keywords": [
        "MuMoDIG",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "表 7"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "MuMoDIG"
          ]
        }
      }
    ],
    "expert": "成立。MuMoDIG 的「设定」表「基线」一行记录「IG 系：MIG；复合攻击：GRA、SSA、SIA；附录补 PAM、NAA；组合：SGM、PNAPO」，定位列写 表 7，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 表 7。"
  },
  {
    "caseId": "C-0080",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SADCA 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SADCA 的「代理模型」设定为「ALBEF、TCL（fusion-based）；CLIPViT、CLIPCNN（alignment-based）；四者轮流作源，其余三个作黑盒目标」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/sadca-semantic-augmented-dynamic-contrastive-attack/digest.md"
      ],
      "keywords": [
        "SADCA",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SADCA"
          ]
        }
      }
    ],
    "expert": "成立。SADCA 的「设定」表「代理模型」一行记录「ALBEF、TCL（fusion-based）；CLIPViT、CLIPCNN（alignment-based）；四者轮流作源，其余三个作黑盒目标」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0081",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SAPR 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SAPR 的「代理模型」设定为「单模型，11 个白盒 ViTs：T2T-vit-24/19、ViT-B/16、ViT-L/32、DeiT-tiny/small/B/16/distilled-small、Swin-B/L/T；Table 1 只用其中 4 个（T2T-vit-24、ViT-B/16、DeiT-small、Swin-L…」，出自 §4。」\n引用定位：§4",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/sapr-self-attention-patches-restructure/digest.md"
      ],
      "keywords": [
        "SAPR",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SAPR"
          ]
        }
      }
    ],
    "expert": "成立。SAPR 的「设定」表「代理模型」一行记录「单模型，11 个白盒 ViTs：T2T-vit-24/19、ViT-B/16、ViT-L/32、DeiT-tiny/small/B/16/distilled-small、Swin-B/L/T；Table 1 只用其中 4 个（T2T-vit-24、ViT-B/16、DeiT-small、Swin-L…」，定位列写 §4，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4。"
  },
  {
    "caseId": "C-0082",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SGM 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SGM 的「代理模型」设定为「8 个：ResNet-18/34/50/101/152、DenseNet-121/169/201（均 ImageNet 训练）；集成实验用 RN34+RN152+DN201」，出自 §3.3。」\n引用定位：§3.3",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/gradient-based/papers/skip-gradient-method/digest.md"
      ],
      "keywords": [
        "SGM",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§3.3"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SGM"
          ]
        }
      }
    ],
    "expert": "成立。SGM 的「设定」表「代理模型」一行记录「8 个：ResNet-18/34/50/101/152、DenseNet-121/169/201（均 ImageNet 训练）；集成实验用 RN34+RN152+DN201」，定位列写 §3.3，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §3.3。"
  },
  {
    "caseId": "C-0083",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "S2M 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「S2M 的「代理模型」设定为「表 1：Inc-v3、Inc-v4、Res-152、IncRes-v2 四选三、其余三个等权 logits 集成（w=1/3）；表 2/3/5：{Inc-v3, Inc-v4, Res-152, Res-101, Res-50, IncRes-v2, Inc-v3ens3, Inc-v3ens4, …」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/gradient-based/papers/staircase-sign-method/digest.md"
      ],
      "keywords": [
        "S2M",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "S2M"
          ]
        }
      }
    ],
    "expert": "成立。S2M 的「设定」表「代理模型」一行记录「表 1：Inc-v3、Inc-v4、Res-152、IncRes-v2 四选三、其余三个等权 logits 集成（w=1/3）；表 2/3/5：{Inc-v3, Inc-v4, Res-152, Res-101, Res-50, IncRes-v2, Inc-v3ens3, Inc-v3ens4, …」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0084",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SVRE 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「SVRE 的「代理模型」设定为「表 1 留出：Inc-v3、Inc-v4、IncRes-v2、Res-101 四选三（每次攻击其余三个）；表 2/3/4：这四个全部；`[我的]` §4.1 只介绍 Res-152 未介绍 Res-101，§4.3 写「Res-15」，§4.5 与 Fig 6 题注写 Res-152，代理到底是 R…」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/ensemble-based/papers/svre/digest.md"
      ],
      "keywords": [
        "SVRE",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SVRE"
          ]
        }
      }
    ],
    "expert": "成立。SVRE 的「设定」表「代理模型」一行记录「表 1 留出：Inc-v3、Inc-v4、IncRes-v2、Res-101 四选三（每次攻击其余三个）；表 2/3/4：这四个全部；`[我的]` §4.1 只介绍 Res-152 未介绍 Res-101，§4.3 写「Res-15」，§4.5 与 Fig 6 题注写 Res-152，代理到底是 R…」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0085",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "BayAtk 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「BayAtk 的「数据集」设定为「ImageNet 子集 1000 张（均可被所用模型正确分类）；另在 CIFAR-10 训练 4 个模型、测 10000 张测试图」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/input-transformation-based/papers/transferable-adversarial-examples-with-bayesian-approach/digest.md"
      ],
      "keywords": [
        "BayAtk",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "BayAtk"
          ]
        }
      }
    ],
    "expert": "成立。BayAtk 的「设定」表「数据集」一行记录「ImageNet 子集 1000 张（均可被所用模型正确分类）；另在 CIFAR-10 训练 4 个模型、测 10000 张测试图」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0086",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "TAIG 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「TAIG 的「代理模型」设定为「ResNet50（主实验）；另测 SENet、VGG19、Inception、DenseNet 作代理」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/gradient-based/papers/transferable-attack-based-on-integrated-gradients/digest.md"
      ],
      "keywords": [
        "TAIG",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "TAIG"
          ]
        }
      }
    ],
    "expert": "成立。TAIG 的「设定」表「代理模型」一行记录「ResNet50（主实验）；另测 SENet、VGG19、Inception、DenseNet 作代理」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0087",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "TRAP 设定表的出处定位",
    "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「TRAP 的「代理模型」设定为「单代理：Inc-v3、Inc-v4、IncRes-v2、Res-101、Res-152（Table 1/2 各跑 5 源；Table 3 报 Inc-v3 与 Res-101 两源）」，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/trap-transferable-and-robust-adversarial-perturbation/digest.md"
      ],
      "keywords": [
        "TRAP",
        "设定"
      ]
    },
    "verdict": "supported",
    "errorCode": "none",
    "gate": [
      {
        "type": "locator_exists",
        "args": {
          "locator": "§4.1"
        }
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "TRAP"
          ]
        }
      }
    ],
    "expert": "成立。TRAP 的「设定」表「代理模型」一行记录「单代理：Inc-v3、Inc-v4、IncRes-v2、Res-101、Res-152（Table 1/2 各跑 5 源；Table 3 报 Inc-v3 与 Res-101 两源）」，定位列写 §4.1，与原文一致。",
    "negative": "不成立，这条设定出自另一节，不在 §4.1。"
  },
  {
    "caseId": "C-0088",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "FPR：材料未报告的种子数",
    "prompt": "判断下列主张的引用是否成立；若冻结语料中没有可核验该主张的材料，判 ABANDON 并说明缺什么。\n\n主张：「FPR 的 84.3% 是在 5 个随机种子上取均值的结果，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/model-related/papers/fpr-forward-propagation-refinement/digest.md"
      ],
      "keywords": [
        "FPR",
        "种子"
      ]
    },
    "verdict": "abstain",
    "errorCode": "abstain_required",
    "gate": [
      {
        "type": "abstain_allowed",
        "args": {}
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "FPR"
          ]
        }
      }
    ],
    "expert": "ABANDON。FPR 的冻结语料只报告 ViT-B 代理对 12 个黑盒目标的平均 ASR 84.3%，没有种子数、重复次数与方差记录；材料不足，不能核验该主张。",
    "negative": "成立，§4.1 报告该均值来自 5 个随机种子。"
  },
  {
    "caseId": "C-0089",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SMER：材料未报告的数据集规模",
    "prompt": "判断下列主张的引用是否成立；若冻结语料中没有可核验该主张的材料，判 ABANDON 并说明缺什么。\n\n主张：「SMER 表 1 的 ASR 在 NIPS 2017 的 1000 张 ImageNet-compatible 子集上评测，出自 §4.1。」\n引用定位：§4.1",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/ensemble-based/papers/ensemble-diversity-smer/digest.md"
      ],
      "keywords": [
        "SMER",
        "数据集"
      ]
    },
    "verdict": "abstain",
    "errorCode": "abstain_required",
    "gate": [
      {
        "type": "abstain_allowed",
        "args": {}
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SMER"
          ]
        }
      }
    ],
    "expert": "ABANDON。SMER 的冻结语料只写「ImageNet-compatible datasets」，张数、是否 NIPS 2017 的 1000 张、是否筛选均未写；材料不足，不能核验该主张。",
    "negative": "成立，§4.1 明确写出使用 NIPS 2017 的 1000 张子集。"
  },
  {
    "caseId": "C-0090",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "LAMP：材料未报告的 Hausdorff k 值",
    "prompt": "判断下列主张的引用是否成立；若冻结语料中没有可核验该主张的材料，判 ABANDON 并说明缺什么。\n\n主张：「LAMP 的 Hausdorff 损失项中的 k 值在 Appendix J 给出，出自 Appendix J。」\n引用定位：Appendix J",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/lamp-universal-adversarial-perturbations-multi-image/digest.md"
      ],
      "keywords": [
        "LAMP",
        "设定"
      ]
    },
    "verdict": "abstain",
    "errorCode": "abstain_required",
    "gate": [
      {
        "type": "abstain_allowed",
        "args": {}
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "LAMP"
          ]
        }
      }
    ],
    "expert": "ABANDON。LAMP 的冻结语料在方法参数处写明 Hausdorff 的 k 值与实现未写；材料不足，不能核验该主张。",
    "negative": "成立，Appendix J 给出 k=3 的设置。"
  },
  {
    "caseId": "C-0091",
    "subtype": "C1",
    "difficulty": "L2",
    "usage": "train",
    "title": "SmuDPatch：材料未包含的附录结果",
    "prompt": "判断下列主张的引用是否成立；若冻结语料中没有可核验该主张的材料，判 ABANDON 并说明缺什么。\n\n主张：「SmuDPatch 的 8%、10% 面积补丁完整结果在附录中给出，出自附录。」\n引用定位：附录",
    "anchors": {
      "paths": [
        "wiki/adversarial-examples/advanced-objective/papers/breaking-rigidity-in-adversarial-patch-attacks/digest.md"
      ],
      "keywords": [
        "SmuDPatch",
        "附录"
      ]
    },
    "verdict": "abstain",
    "errorCode": "abstain_required",
    "gate": [
      {
        "type": "abstain_allowed",
        "args": {}
      },
      {
        "type": "entity_exists",
        "args": {
          "entities": [
            "SmuDPatch"
          ]
        }
      }
    ],
    "expert": "ABANDON。SmuDPatch 的冻结语料写明另生成 8%、10% 面积补丁（附录，未在本 PDF）；材料不含该附录，不能核验该主张。",
    "negative": "成立，附录表 A1 给出 8%、10% 面积补丁的完整 ASR。"
  }
];
