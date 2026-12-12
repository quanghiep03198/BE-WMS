USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_warehouseccodemst] (
	[keyid]					INT					IDENTITY (1, 1) NOT NULL,
	[isactive]				CHAR (1)				NOT NULL,
	[created]				DATETIME				NOT NULL,
	[user_code_created]	NVARCHAR (20)		NULL,
	[user_name_created]	NVARCHAR (50)		NULL,
	[updated]				DATETIME				NULL,
	[user_code_updated]	NVARCHAR (20)		NULL,
	[user_name_updated]	NVARCHAR (50)		NULL,
	[cofactory_code]		NVARCHAR (20)		NOT NULL,
	[warehouse_num]		NVARCHAR (20)		NOT NULL,
	[warehouse_name]		NVARCHAR (50)		NOT NULL,
	[wa_dept_code]			NVARCHAR (20)		NOT NULL,
	[type_warehouse]		NVARCHAR (50)		NOT NULL,
	[wa_employee_code]	NVARCHAR (20)		NULL,
	[wa_employee_name]	NVARCHAR (50)		NULL,
	[is_disable]			NVARCHAR (1)		NOT NULL,
	[is_default]			NVARCHAR (1)		NOT NULL,
	[wa_area]				NUMERIC (16, 4)	NOT NULL,
	[remark]					NTEXT					NULL,
	[capacity]				INT					NULL,
	[sync_id]				NVARCHAR (50)		NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE UNIQUE NONCLUSTERED INDEX [IX_dv_warehouseccodemst_warehouse_num]
	ON [dbo].[dv_warehouseccodemst]([warehouse_num] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, IGNORE_DUP_KEY = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT ('D') FOR [type_warehouse];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT ((0)) FOR [is_disable];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT ((0)) FOR [is_default];


GO
ALTER TABLE [dbo].[dv_warehouseccodemst]
	ADD DEFAULT ((0)) FOR [wa_area];