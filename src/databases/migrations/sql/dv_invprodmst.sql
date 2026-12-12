USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_invprodmst] (
	[keyid]						INT					IDENTITY (1, 1) NOT NULL,
	[isactive]					CHAR (1)				NOT NULL,
	[created]					DATETIME				NOT NULL,
	[user_code_created]		NVARCHAR (20)		NULL,
	[user_name_created]		NVARCHAR (50)		NULL,
	[updated]					DATETIME				NULL,
	[user_code_updated]		NVARCHAR (20)		NULL,
	[user_name_updated]		NVARCHAR (50)		NULL,
	[inv_type]					NVARCHAR (20)		NULL,
	[cofactory_code]			NVARCHAR (20)		NULL,
	[cofactory_code_mes]		NVARCHAR (20)		NULL,
	[inv_yearmonth]			NVARCHAR (20)		NULL,
	[custbrand_id]				NVARCHAR (255)		NULL,
	[brand_name]				NVARCHAR (255)		NULL,
	[shoestyle_cofactory]	NVARCHAR (255)		NULL,
	[cust_shoestyle]			NVARCHAR (255)		NULL,
	[mo_no]						NVARCHAR (50)		NULL,
	[mo_no_seq]					NVARCHAR (20)		NULL,
	[po]							NVARCHAR (50)		NULL,
	[or_no]						NVARCHAR (50)		NULL,
	[size_numcode]				NVARCHAR (20)		NULL,
	[inv_initialqty]			NUMERIC (16, 4)	NULL,
	[inv_istotalqty]			NUMERIC (16, 4)	NULL,
	[inv_ostotalqty]			NUMERIC (16, 4)	NULL,
	[inv_finalqty]				NUMERIC (16, 4)	NULL,
	[remark]						NVARCHAR (255)		NULL,
	[inv_manualqty]			NUMERIC (16, 4)	NULL,
	[sole_tag]					NVARCHAR (20)		NULL,
	[mo_qty]						NUMERIC (16, 4)	NULL,
	[inv_manualqtyout]		NUMERIC (16, 4)	NULL,
	[or_qty]						NUMERIC (16, 4)	NULL,
	[update_time_system]		DATETIME				NULL,
	[color_sn]					NVARCHAR (50)		NULL,
	[shoestyle_codecust]		NVARCHAR (255)		NULL,
	[shoestyle_namecust]		NVARCHAR (255)		NULL,
	[sourcekeyid]				INT					NULL,
	CONSTRAINT [PK_dv_invprodmst_keyid] PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_dv_invprodmst_SizeData]
	ON [dbo].[dv_invprodmst]([mo_no] ASC, [inv_yearmonth] ASC, [brand_name] ASC, [shoestyle_cofactory] ASC, [inv_type] ASC, [cust_shoestyle] ASC, [size_numcode] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_dv_invprodmst_YearMonth]
	ON [dbo].[dv_invprodmst]([inv_yearmonth] ASC, [isactive] ASC, [inv_type] ASC)
	INCLUDE([mo_no], [brand_name], [shoestyle_cofactory], [cust_shoestyle], [mo_qty], [inv_initialqty], [inv_istotalqty], [inv_manualqty], [inv_ostotalqty], [inv_manualqtyout], [inv_finalqty], [po]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_Inv_Type_MoNo]
	ON [dbo].[dv_invprodmst]([inv_type] ASC)
	INCLUDE([mo_no], [size_numcode], [mo_qty], [inv_istotalqty], [inv_manualqty], [inv_ostotalqty], [inv_manualqtyout]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT (NULL) FOR [po];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_initialqty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_istotalqty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_ostotalqty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_finalqty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_manualqty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [mo_qty];


GO
ALTER TABLE [dbo].[dv_invprodmst]
	ADD DEFAULT ((0)) FOR [inv_manualqtyout];