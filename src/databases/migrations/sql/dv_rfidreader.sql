USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_rfidreader] (
	[id]						INT					IDENTITY (1, 1) NOT NULL,
	[isactive]				CHAR (1)				NOT NULL,
	[created]				DATETIME				NOT NULL,
	[user_code_created]	NVARCHAR (20)		NULL,
	[user_name_created]	NVARCHAR (50)		NULL,
	[updated]				DATETIME				NULL,
	[user_code_updated]	NVARCHAR (20)		NULL,
	[user_name_updated]	NVARCHAR (50)		NULL,
	[cofactory_code]		NVARCHAR (20)		NULL,
	[device_name]			NVARCHAR (500)		NULL,
	[ip_address]			NVARCHAR (200)		NULL,
	[TraditionalChinese]	NVARCHAR (1000)	NULL,
	[SimplifiedChinese]	NVARCHAR (1000)	NULL,
	[Vietnamese]			NVARCHAR (1000)	NULL,
	[Khmer]					NVARCHAR (1000)	NULL,
	[English]				NVARCHAR (1000)	NULL,
	[ip_port]				NVARCHAR (10)		NULL,
	[state]					CHAR (1)				NULL,
	[F_C]						CHAR (1)				NULL,
	[device_sn]				NVARCHAR (255)		NULL,
	[device_ant]			NVARCHAR (255)		NULL,
	[dept_code]				NVARCHAR (50)		NULL,
	[dept_name]				NVARCHAR (50)		NULL,
	[remark]					NTEXT					NULL,
	[DECKERS_NAME]			NVARCHAR (255)		NULL,
	[R05_name]				NVARCHAR (255)		NULL,
	[line_lead]				NVARCHAR (100)		NULL,
	[sort]					NVARCHAR (255)		NULL,
	[sub_cofactory_code]	CHAR (1)				NULL,
	CONSTRAINT [PK_dv_rfidreader_keyid] PRIMARY KEY CLUSTERED ([id] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_rfidreader_device]
	ON [dbo].[dv_rfidreader]([device_name] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_rfidreader]
	ADD CONSTRAINT [DF__dv_rfidre__isact__3B2BBE9D] DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_rfidreader]
	ADD CONSTRAINT [DF__dv_rfidre__creat__3C1FE2D6] DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_rfidreader]
	ADD DEFAULT ('') FOR [line_lead];


GO
ALTER TABLE [dbo].[dv_rfidreader]
	ADD DEFAULT ('') FOR [sort];


GO
ALTER TABLE [dbo].[dv_rfidreader]
	ADD DEFAULT ('A') FOR [sub_cofactory_code];