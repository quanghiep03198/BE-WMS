USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_productmst] (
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
	[mat_code]						NVARCHAR (20)	NOT NULL,
	[bs_id]							NVARCHAR (20)	NULL,
	[shoestyle_systemcodefty]	NVARCHAR (20)	NOT NULL,
	[shoestyle_templink]			NVARCHAR (20)	NULL,
	[size_code]						NVARCHAR (20)	NOT NULL,
	[size_numcode]					NVARCHAR (10)	NULL,
	[so_no]							NVARCHAR (20)	NULL,
	[mat_color]						NVARCHAR (100)	NULL,
	[mat_ecolor]					NVARCHAR (150)	NULL,
	[product_codecat]				NVARCHAR (20)	NOT NULL,
	[mat_upper]						NVARCHAR (255)	NULL,
	[mat_outsole]					NVARCHAR (255)	NULL,
	[color_sn]						NVARCHAR (100)	NULL,
	[inventory_code]				NVARCHAR (100)	NULL,
	[upload_file]					NVARCHAR (100)	NULL,
	[upload_path]					NVARCHAR (255)	NULL,
	[so_note1]						NTEXT				NULL,
	[upload_file_note1]			NVARCHAR (100)	NULL,
	[upload_path_note1]			NVARCHAR (255)	NULL,
	[so_note2]						NTEXT				NULL,
	[upload_file_note2]			NVARCHAR (100)	NULL,
	[upload_path_note2]			NVARCHAR (255)	NULL,
	[so_note3]						NTEXT				NULL,
	[upload_file_note3]			NVARCHAR (100)	NULL,
	[upload_path_note3]			NVARCHAR (255)	NULL,
	[so_note4]						NTEXT				NULL,
	[upload_file_note4]			NVARCHAR (100)	NULL,
	[upload_path_note4]			NVARCHAR (255)	NULL,
	[so_note5]						NTEXT				NULL,
	[upload_file_note5]			NVARCHAR (100)	NULL,
	[upload_path_note5]			NVARCHAR (255)	NULL,
	[so_note6]						NTEXT				NULL,
	[upload_file_note6]			NVARCHAR (100)	NULL,
	[upload_path_note6]			NVARCHAR (255)	NULL,
	[so_note8]						NTEXT				NULL,
	[upload_file_note8]			NVARCHAR (100)	NULL,
	[upload_path_note8]			NVARCHAR (255)	NULL,
	[so_note9]						NTEXT				NULL,
	[upload_file_note9]			NVARCHAR (100)	NULL,
	[upload_path_note9]			NVARCHAR (255)	NULL,
	[so_note10]						NTEXT				NULL,
	[upload_file_note10]			NVARCHAR (100)	NULL,
	[upload_path_note10]			NVARCHAR (255)	NULL,
	[dept_code]						NVARCHAR (20)	NOT NULL,
	[dept_name]						NVARCHAR (20)	NOT NULL,
	[remark]							NTEXT				NULL,
	[pucl_templink]				NVARCHAR (20)	NULL,
	[is_purchsctrl_change]		BIT				NOT NULL,
	[purchsctrl_change_time]	DATETIME			NULL,
	[is_order_obtain]				BIT				NOT NULL,
	[status_purchplan]			NVARCHAR (20)	NOT NULL,
	[status_prodform]				NVARCHAR (20)	NOT NULL,
	[status_approve]				NVARCHAR (20)	NOT NULL,
	[isdisabled]					BIT				NOT NULL,
	[disable_time]					DATETIME			NULL,
	[employee_code_disable]		NVARCHAR (20)	NULL,
	[employee_name_disable]		NVARCHAR (50)	NULL,
	[yss_pro_no]					NVARCHAR (20)	NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_productmst_matcode]
	ON [dbo].[ta_productmst]([mat_code] ASC)
	INCLUDE([color_sn]) WHERE ([isactive] = 'Y') WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ProductMst_Style_Color]
	ON [dbo].[ta_productmst]([shoestyle_systemcodefty] ASC, [color_sn] ASC)
	INCLUDE([mat_code]) WHERE ([isactive] = 'Y') WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_productmst_mat_code]
	ON [dbo].[ta_productmst]([mat_code] ASC)
	INCLUDE([mat_ecolor]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];