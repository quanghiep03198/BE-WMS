USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_ordermst] (
	[keyid]							INT					NOT NULL,
	[isactive]						CHAR (1)				NOT NULL,
	[created]						DATETIME				NOT NULL,
	[user_code_created]			NVARCHAR (20)		NULL,
	[user_name_created]			NVARCHAR (50)		NULL,
	[updated]						DATETIME				NULL,
	[user_code_updated]			NVARCHAR (20)		NULL,
	[user_name_updated]			NVARCHAR (50)		NULL,
	[or_no]							NVARCHAR (20)		NOT NULL,
	[or_date]						DATE					NOT NULL,
	[custbrand_id]					NVARCHAR (20)		NOT NULL,
	[type_order]					NVARCHAR (20)		NOT NULL,
	[isselfpre]						BIT					NOT NULL,
	[status_production]			NVARCHAR (20)		NOT NULL,
	[status_outstore]				NVARCHAR (20)		NOT NULL,
	[status_cancel]				NVARCHAR (20)		NOT NULL,
	[or_status_box]				BIT					NOT NULL,
	[or_cancel]						BIT					NOT NULL,
	[or_status_packlist]			BIT					NOT NULL,
	[or_status_packlist1]		NVARCHAR (20)		NOT NULL,
	[or_packlistboxes]			NUMERIC (16, 4)	NULL,
	[or_packlistqty]				NUMERIC (16, 4)	NULL,
	[or_custpo]						NVARCHAR (50)		NULL,
	[or_custpoone]					NVARCHAR (100)		NULL,
	[or_custsub]					NVARCHAR (100)		NULL,
	[or_custitem]					NVARCHAR (100)		NULL,
	[or_custgroup]					NVARCHAR (100)		NULL,
	[mat_code]						NVARCHAR (20)		NOT NULL,
	[size_code]						NVARCHAR (20)		NOT NULL,
	[or_custcolor]					NVARCHAR (100)		NULL,
	[or_stock]						NVARCHAR (20)		NULL,
	[factory_code_orders]		NVARCHAR (20)		NOT NULL,
	[factory_name_orders]		NVARCHAR (50)		NOT NULL,
	[factory_code_produce]		NVARCHAR (20)		NOT NULL,
	[factory_name_produce]		NVARCHAR (50)		NOT NULL,
	[factory_code_export]		NVARCHAR (20)		NOT NULL,
	[factory_name_export]		NVARCHAR (50)		NOT NULL,
	[or_deliverdate]				DATE					NOT NULL,
	[or_deliverdate_confirm]	DATE					NOT NULL,
	[type_export]					NVARCHAR (20)		NULL,
	[dep_no]							NVARCHAR (20)		NULL,
	[or_orderconfirm_date]		DATE					NULL,
	[or_product_date]				DATE					NULL,
	[or_totalqty]					NUMERIC (16, 4)	NOT NULL,
	[or_totalcqty]					NUMERIC (16, 4)	NULL,
	[currency_code]				NVARCHAR (20)		NOT NULL,
	[or_price_default]			NUMERIC (18, 4)	NULL,
	[or_price]						NUMERIC (18, 4)	NULL,
	[or_price_low]					NUMERIC (18, 4)	NULL,
	[or_totalamt]					NUMERIC (18, 4)	NULL,
	[or_price_note]				NTEXT					NULL,
	[or_reason_special]			NTEXT					NULL,
	[iscancel]						BIT					NOT NULL,
	[or_reason_cancel]			NTEXT					NULL,
	[isdocclose]					BIT					NOT NULL,
	[employee_code_docclose]	NVARCHAR (20)		NULL,
	[employee_name_docclose]	NVARCHAR (50)		NULL,
	[docclose_date]				DATE					NULL,
	[mo_no]							NVARCHAR (20)		NULL,
	[mo_templink]					NVARCHAR (20)		NULL,
	[dept_code]						NVARCHAR (20)		NOT NULL,
	[dept_name]						NVARCHAR (50)		NOT NULL,
	[yss_order_auto]				NVARCHAR (20)		NULL,
	[remark]							NTEXT					NULL,
	[buy_month]						INT					NULL,
	[or_midiansize]				NCHAR (20)			NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [idx_or_custpo]
	ON [dbo].[ta_ordermst]([or_custpo] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [idx_or_custpoone]
	ON [dbo].[ta_ordermst]([or_custpoone] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_ordermst_MoNo]
	ON [dbo].[ta_ordermst]([mo_no] ASC, [isactive] ASC)
	INCLUDE([or_deliverdate]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_ordermst_po_active]
	ON [dbo].[ta_ordermst]([isactive] ASC, [custbrand_id] ASC)
	INCLUDE([or_custpo], [or_custpoone], [or_totalqty], [or_totalcqty]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[ta_ordermst]
	ADD CONSTRAINT [DF_ta_ordermst_isdocclose] DEFAULT ((0)) FOR [isdocclose];