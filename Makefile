# 栎匣巡展：箱件封签点交台 —— 任务入口（GNU make / Windows 亦可）
# 等价的跨平台入口：node tool/task.mjs <目标>
NODE ?= node

.PHONY: help part-audit cold-up coldup smoke-legacy seed build typecheck verify opposition-gate rights-audit provenance evidence all clean

help:
	@$(NODE) tool/task.mjs help

part-audit:
	@$(NODE) tool/task.mjs part-audit

cold-up:
	@$(NODE) tool/task.mjs cold-up

coldup:
	@$(NODE) tool/task.mjs coldup

smoke-legacy:
	@$(NODE) tool/task.mjs smoke-legacy

seed:
	@$(NODE) tool/task.mjs seed

build:
	@$(NODE) tool/task.mjs build

typecheck:
	@$(NODE) tool/task.mjs typecheck

verify:
	@$(NODE) tool/task.mjs verify

opposition-gate:
	@$(NODE) tool/task.mjs opposition-gate

rights-audit:
	@$(NODE) tool/task.mjs rights-audit

provenance:
	@$(NODE) tool/task.mjs provenance

evidence:
	@$(NODE) tool/task.mjs evidence

all:
	@$(NODE) tool/task.mjs all

clean:
	@$(NODE) tool/task.mjs clean
