USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_shoefactorymst] (
	[keyid]							INT				NOT NULL,
	[isactive]						CHAR (1)			NOT NULL,
	[created]						DATETIME			NOT NULL,
	[user_code_created]			NVARCHAR (20)	NULL,
	[user_name_created]			NVARCHAR (50)	NULL,
	[updated]						DATETIME			NULL,
	[user_code_updated]			NVARCHAR (20)	NULL,
	[user_name_updated]			NVARCHAR (50)	NULL,
	[cofactory_code]				NVARCHAR (20)	NOT NULL,
	[custbrand_id]					NVARCHAR (20)	NOT NULL,
	[bs_id]							NVARCHAR (20)	NOT NULL,
	[shoestyle_code]				NVARCHAR (20)	NOT NULL,
	[shoestyle_name]				NVARCHAR (50)	NULL,
	[shoestyle_codefactory]		NVARCHAR (20)	NOT NULL,
	[shoestyle_systemcodefty]	NVARCHAR (20)	NOT NULL,
	[shoestyle_templink]			NVARCHAR (20)	NULL,
	[shoestyle_codecust]			NVARCHAR (50)	NULL,
	[shoestyle_namecust]			NVARCHAR (100)	NULL,
	[handover_date]				DATE				NULL,
	[employee_code]				NVARCHAR (20)	NULL,
	[size_code]						NVARCHAR (20)	NOT NULL,
	[factory_code]					NVARCHAR (255)	NULL,
	[shoelast_code]				NVARCHAR (50)	NULL,
	[shoelast_name]				NVARCHAR (100)	NULL,
	[platform_code]				NVARCHAR (50)	NULL,
	[so_no]							NVARCHAR (20)	NULL,
	[facial_master_code]			NVARCHAR (20)	NULL,
	[facial_master_name]			NVARCHAR (50)	NULL,
	[bottom_master_code]			NVARCHAR (20)	NULL,
	[bottom_master_name]			NVARCHAR (50)	NULL,
	[type_shoe_a]					NVARCHAR (20)	NULL,
	[type_shoe_b]					NVARCHAR (20)	NULL,
	[type_antiwater]				NVARCHAR (20)	NULL,
	[dept_code]						NVARCHAR (20)	NOT NULL,
	[dept_name]						NVARCHAR (20)	NOT NULL,
	[sf_templink]					NVARCHAR (20)	NOT NULL,
	[upload_file]					NVARCHAR (100)	NULL,
	[upload_path]					NVARCHAR (255)	NULL,
	[yss_model_no]					NVARCHAR (20)	NULL,
	[remark]							NTEXT				NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE CLUSTERED INDEX [ClusteredIndex-20250814-152442]
	ON [dbo].[ta_shoefactorymst]([custbrand_id] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_shoefactorymst_StyleCode]
	ON [dbo].[ta_shoefactorymst]([shoestyle_systemcodefty] ASC, [isactive] ASC)
	INCLUDE([shoestyle_codefactory]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];