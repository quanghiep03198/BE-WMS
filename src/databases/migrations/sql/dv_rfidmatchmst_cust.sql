USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_rfidmatchmst_cust] (
	[keyid]						INT					IDENTITY (1, 1) NOT FOR REPLICATION NOT NULL,
	[isactive]					CHAR (1)				NOT NULL,
	[created]					DATETIME				NOT NULL,
	[user_code_created]		NVARCHAR (20)		NULL,
	[user_name_created]		NVARCHAR (50)		NULL,
	[updated]					DATETIME				NULL,
	[user_code_updated]		NVARCHAR (20)		NULL,
	[user_name_updated]		NVARCHAR (50)		NULL,
	[ri_date]					DATE					NOT NULL,
	[mo_no]						NVARCHAR (20)		NOT NULL,
	[mo_noseq]					NVARCHAR (20)		NULL,
	[ri_cancel]					BIT					NOT NULL,
	[ri_reason_cancel]		NTEXT					NULL,
	[ri_cancel_date]			DATE					NULL,
	[factory_code_orders]	NVARCHAR (20)		NOT NULL,
	[factory_name_orders]	NVARCHAR (50)		NOT NULL,
	[factory_code_produce]	NVARCHAR (20)		NOT NULL,
	[factory_name_produce]	NVARCHAR (50)		NOT NULL,
	[shoestyle_codefactory]	NVARCHAR (20)		NOT NULL,
	[mat_code]					NVARCHAR (20)		NOT NULL,
	[cust_shoestyle]			NVARCHAR (100)		NOT NULL,
	[or_no]						NVARCHAR (20)		NULL,
	[or_custpo]					NVARCHAR (50)		NULL,
	[size_code]					NVARCHAR (20)		NOT NULL,
	[size_numcode]				NVARCHAR (10)		NOT NULL,
	[size_qty]					NUMERIC (16, 4)	NOT NULL,
	[EPC_Code]					NVARCHAR (50)		NOT NULL,
	[ri_type]					NVARCHAR (10)		NOT NULL,
	[ri_foot]					NVARCHAR (10)		NOT NULL,
	[dept_code]					NVARCHAR (20)		NULL,
	[dept_name]					NVARCHAR (50)		NULL,
	[remark]						NTEXT					NULL,
	[mo_no_actual]				NVARCHAR (20)		NULL,
	[sourcekeyid]				INT					NULL,
	[upc]							NVARCHAR (255)		NULL,
	[color_sn]					NVARCHAR (255)		NULL,
	[shoestyle_codecust]		NVARCHAR (255)		NULL,
	[po_Baoshen]				NVARCHAR (255)		NULL,
	[time_Baoshen]				DATETIME				NULL,
	[sync_id]					NVARCHAR (50)		NULL,
	CONSTRAINT [PK_dv_rfidmatchmst_keyid_copy1] PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE UNIQUE NONCLUSTERED INDEX [EPC_Code]
	ON [dbo].[dv_rfidmatchmst_cust]([EPC_Code] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, IGNORE_DUP_KEY = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_dv_rfidmatchmst_cust_EPC]
	ON [dbo].[dv_rfidmatchmst_cust]([EPC_Code] ASC)
	INCLUDE([shoestyle_codefactory], [color_sn], [mat_code]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT ((0)) FOR [ri_cancel];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT ((0)) FOR [size_qty];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT ('A') FOR [ri_type];


GO
ALTER TABLE [dbo].[dv_rfidmatchmst_cust]
	ADD DEFAULT ('A') FOR [ri_foot];